/**
 * Google Calendar connector (CON-19, with CON-02/05/06/13 built in).
 *
 * Indexes the events of the connected calendars (default: the primary calendar; Source.config
 * .calendarIds may list others) from 90 days back to 180 days ahead, one document per event (each
 * occurrence of a recurring event is its own document). Content: title, time, organizer, attendees
 * with their responses, location, video-call link and description.
 *
 * Full sync (first run, or daily so the window slides): events.list with timeMin/timeMax and
 * singleEvents, all pages, then purgeUnseen. Incremental sync: events.list with the stored
 * nextSyncToken per calendar; cancelled events and events that left the window are deleted. A 410
 * (token expired) falls back to a full sync.
 * Access (CON-02): restricted to the organizer, the attendees and the connected account.
 */

import { google, type calendar_v3 } from "googleapis";
import { prisma } from "@/lib/db";
import { errorStatus } from "@/lib/retry";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import {
  deleteDocuments,
  purgeUnseen,
  upsertDocument,
  type AccessPrincipal,
  type DocumentAccessInput,
} from "@/modules/sources/pipeline";
import { authorizedGoogleClient, googleCall, mapPool, mergeSyncCursor } from "./google-auth";

const PRODUCT = "Google Calendar" as const;

export const WINDOW_PAST_DAYS = 90;
export const WINDOW_FUTURE_DAYS = 180;
/** The window moves every day, so a full listing runs at least daily. */
export const FULL_RESYNC_MS = 24 * 3600_000;
const CONCURRENCY = 3;
const DAY = 86_400_000;

type CalendarEvent = calendar_v3.Schema$Event;

export interface CalendarCursor {
  /** nextSyncToken per calendar id. */
  syncTokens?: Record<string, string>;
  calendarsKey?: string;
  fullSyncedAt?: string;
}

export function calendarIdsOf(config: Record<string, unknown>): string[] {
  const ids = Array.isArray(config.calendarIds)
    ? config.calendarIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  return ids.length ? [...new Set(ids)] : ["primary"];
}

export function eventExternalId(calendarId: string, eventId: string): string {
  return `${calendarId}:${eventId}`;
}

// ── Calendar picker (GET /api/sources/:id/calendars) ──────────────────────────

export interface CalendarOption {
  id: string;
  name: string;
  primary: boolean;
  /** owner | writer | reader | freeBusyReader. Free/busy-only calendars have no event details. */
  accessRole: string | null;
}

/**
 * The calendars on the connected account's calendar list (its own, shared and subscribed ones), for
 * the picker. Free/busy-only calendars are left out: Noviant could read no titles or attendees there.
 */
export async function listCalendars(source: Parameters<typeof authorizedGoogleClient>[0]): Promise<CalendarOption[]> {
  const auth = await authorizedGoogleClient(source, PRODUCT);
  const calendar = google.calendar({ version: "v3", auth });
  const out: CalendarOption[] = [];
  let pageToken: string | undefined;
  do {
    const res = await googleCall(PRODUCT, () =>
      calendar.calendarList.list({ maxResults: 250, pageToken, showHidden: true, fields: "nextPageToken,items(id,summary,summaryOverride,primary,accessRole)" })
    );
    for (const c of res.data.items ?? []) {
      if (!c.id || c.accessRole === "freeBusyReader") continue;
      // The primary calendar keeps the id "primary" (the connector's default), so choosing it in the
      // picker doesn't change its events' document ids.
      out.push({ id: c.primary ? "primary" : c.id, name: c.summaryOverride || c.summary || c.id, primary: !!c.primary, accessRole: c.accessRole ?? null });
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && out.length < 1000);
  return out.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}

// ── Mapping (pure, unit-tested) ───────────────────────────────────────────────

function eventTime(t: calendar_v3.Schema$EventDateTime | undefined): { date: Date | null; allDay: boolean } {
  if (t?.dateTime) return { date: new Date(t.dateTime), allDay: false };
  if (t?.date) return { date: new Date(`${t.date}T00:00:00Z`), allDay: true };
  return { date: null, allDay: false };
}

/** Start and end of an event, or nulls for malformed ones. */
export function eventSpan(event: CalendarEvent): { start: Date | null; end: Date | null; allDay: boolean } {
  const start = eventTime(event.start);
  const end = eventTime(event.end);
  return { start: start.date, end: end.date ?? start.date, allDay: start.allDay };
}

/** Whether an event overlaps [now - 90 days, now + 180 days]. */
export function inWindow(event: CalendarEvent, now = Date.now()): boolean {
  const { start, end } = eventSpan(event);
  if (!start) return false;
  return (end ?? start).getTime() >= now - WINDOW_PAST_DAYS * DAY && start.getTime() <= now + WINDOW_FUTURE_DAYS * DAY;
}

function formatWhen(event: CalendarEvent): string {
  const { start, end, allDay } = eventSpan(event);
  if (!start) return "Unknown time";
  const tz = event.start?.timeZone ? ` (${event.start.timeZone})` : "";
  if (allDay) {
    const lastDay = end ? new Date(end.getTime() - DAY) : start; // end.date is exclusive
    const a = start.toISOString().slice(0, 10);
    const b = lastDay.toISOString().slice(0, 10);
    return a === b || lastDay < start ? `${a} (all day)` : `${a} to ${b} (all day)`;
  }
  const fmt = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return end ? `${fmt(start)} to ${fmt(end)}${tz}` : `${fmt(start)}${tz}`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
}

/** The video-call link: Google Meet (hangoutLink) or the conference's video entry point. */
export function conferenceLink(event: CalendarEvent): string | null {
  if (event.hangoutLink) return event.hangoutLink;
  const video = event.conferenceData?.entryPoints?.find(e => e.entryPointType === "video" && e.uri);
  return video?.uri ?? null;
}

function person(p: { displayName?: string | null; email?: string | null } | undefined): string {
  if (!p) return "";
  if (p.displayName && p.email) return `${p.displayName} <${p.email}>`;
  return p.displayName || p.email || "";
}

const RESPONSE: Record<string, string> = {
  accepted: "accepted",
  declined: "declined",
  tentative: "maybe",
  needsAction: "no response",
};

export interface CalendarEventDocument {
  title: string;
  content: string;
  url: string | null;
  sourceUpdatedAt: Date | null;
  access: DocumentAccessInput;
  metadata: Record<string, unknown>;
}

/** Turn an event into the document we index. `ownerEmail` is the connected account. */
export function buildCalendarEventDocument(event: CalendarEvent, ownerEmail: string | null): CalendarEventDocument {
  const title = event.summary?.trim() || "(No title)";
  const attendees = (event.attendees ?? []).filter(a => !a.resource);
  const rooms = (event.attendees ?? []).filter(a => a.resource).map(a => a.displayName || a.email).filter(Boolean);
  const link = conferenceLink(event);
  const { start, end, allDay } = eventSpan(event);

  const lines = [`Event: ${title}`, `When: ${formatWhen(event)}`];
  if (event.recurringEventId) lines.push("Part of a recurring series");
  if (event.status === "tentative") lines.push("Status: tentative");
  const organizer = person(event.organizer ?? undefined);
  if (organizer) lines.push(`Organizer: ${organizer}`);
  if (attendees.length) {
    lines.push(
      `Attendees: ${attendees
        .map(a => `${person(a)}${a.optional ? " (optional)" : ""}${a.responseStatus ? ` (${RESPONSE[a.responseStatus] ?? a.responseStatus})` : ""}`)
        .join("; ")}`
    );
  }
  const location = [event.location, ...rooms].filter(Boolean).join("; ");
  if (location) lines.push(`Location: ${location}`);
  if (link) lines.push(`Video call: ${link}`);
  if (event.description?.trim()) lines.push("", htmlToText(event.description));

  const principals = new Map<string, AccessPrincipal>();
  const addEmail = (email: string | null | undefined) => {
    const e = email?.trim().toLowerCase();
    if (e) principals.set(e, { type: "email", id: e });
  };
  addEmail(event.organizer?.email);
  addEmail(event.creator?.email);
  attendees.forEach(a => addEmail(a.email));
  addEmail(ownerEmail);

  return {
    title,
    content: lines.join("\n"),
    url: event.htmlLink ?? null,
    sourceUpdatedAt: event.updated ? new Date(event.updated) : null,
    access: { mode: "restricted", principals: [...principals.values()] },
    metadata: {
      source_type: "google_calendar",
      document_title: title,
      file_type: "calendar_event",
      url: event.htmlLink ?? null,
      event_id: event.id ?? null,
      recurring_event_id: event.recurringEventId ?? null,
      start: start?.toISOString() ?? null,
      end: end?.toISOString() ?? null,
      all_day: allDay,
      attendee_count: attendees.length,
      conference_link: link,
    },
  };
}

// ── Sync ──────────────────────────────────────────────────────────────────────

class SyncTokenExpired extends Error {}

interface CalendarRun {
  calendar: calendar_v3.Calendar;
  sourceId: string;
  runId: string;
  ownerEmail: string | null;
  toDelete: Set<string>;
}

async function listEvents(
  run: CalendarRun,
  calendarId: string,
  params: { syncToken?: string; timeMin?: string; timeMax?: string },
  onPage: (events: CalendarEvent[]) => Promise<void>
): Promise<string | null> {
  let pageToken: string | undefined;
  let nextSyncToken: string | null = null;
  try {
    do {
      const res = await googleCall(PRODUCT, () =>
        run.calendar.events.list({
          calendarId,
          singleEvents: true,
          maxResults: 2500,
          pageToken,
          // showDeleted is needed to see cancellations in incremental runs.
          showDeleted: !!params.syncToken,
          ...params,
        })
      );
      await onPage(res.data.items ?? []);
      pageToken = res.data.nextPageToken ?? undefined;
      nextSyncToken = res.data.nextSyncToken ?? nextSyncToken;
    } while (pageToken);
  } catch (err) {
    if (params.syncToken && errorStatus(err) === 410) throw new SyncTokenExpired();
    throw err;
  }
  return nextSyncToken;
}

async function indexEvent(run: CalendarRun, calendarId: string, event: CalendarEvent) {
  if (!event.id) return;
  const externalId = eventExternalId(calendarId, event.id);
  if (event.status === "cancelled" || !inWindow(event)) {
    run.toDelete.add(externalId);
    return;
  }
  const doc = buildCalendarEventDocument(event, run.ownerEmail);
  await upsertDocument({
    runId: run.runId,
    sourceId: run.sourceId,
    externalId,
    title: doc.title,
    url: doc.url,
    fileType: "calendar_event",
    content: doc.content,
    sourceUpdatedAt: doc.sourceUpdatedAt,
    access: doc.access,
    metadata: doc.metadata,
  });
}

async function fullSync(run: CalendarRun, calendarIds: string[], calendarsKey: string): Promise<ConnectorSyncResult> {
  const now = Date.now();
  const timeMin = new Date(now - WINDOW_PAST_DAYS * DAY).toISOString();
  const timeMax = new Date(now + WINDOW_FUTURE_DAYS * DAY).toISOString();
  const syncTokens: Record<string, string> = {};
  for (const calendarId of calendarIds) {
    const token = await listEvents(run, calendarId, { timeMin, timeMax }, events =>
      mapPool(events, CONCURRENCY, e => indexEvent(run, calendarId, e)).then(() => undefined)
    );
    if (token) syncTokens[calendarId] = token;
  }
  // Cancelled ones in the listing were never stored; purge removes everything not seen.
  await purgeUnseen({ runId: run.runId, sourceId: run.sourceId });
  await mergeSyncCursor(run.sourceId, { syncTokens, calendarsKey, fullSyncedAt: new Date().toISOString() });
  return {};
}

async function incrementalSync(run: CalendarRun, calendarIds: string[], cursor: CalendarCursor): Promise<ConnectorSyncResult> {
  const syncTokens: Record<string, string> = { ...(cursor.syncTokens ?? {}) };
  for (const calendarId of calendarIds) {
    const token = syncTokens[calendarId];
    if (!token) throw new SyncTokenExpired();
    const next = await listEvents(run, calendarId, { syncToken: token }, events =>
      mapPool(events, CONCURRENCY, e => indexEvent(run, calendarId, e)).then(() => undefined)
    );
    if (next) syncTokens[calendarId] = next;
  }

  // Retry events whose embedding failed last time.
  const failed = await prisma.document.findMany({
    where: { sourceId: run.sourceId, indexStatus: "failed" },
    select: { externalId: true },
    take: 200,
  });
  for (const { externalId } of failed) {
    const i = externalId.lastIndexOf(":");
    const calendarId = externalId.slice(0, i);
    const eventId = externalId.slice(i + 1);
    try {
      const res = await googleCall(PRODUCT, () => run.calendar.events.get({ calendarId, eventId }));
      await indexEvent(run, calendarId, res.data);
    } catch (err) {
      if (errorStatus(err) === 404 || errorStatus(err) === 410) run.toDelete.add(externalId);
      else throw err;
    }
  }

  if (run.toDelete.size) await deleteDocuments({ runId: run.runId, sourceId: run.sourceId, externalIds: [...run.toDelete] });
  await mergeSyncCursor(run.sourceId, { syncTokens });
  return {};
}

export const syncGoogleCalendar: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await prisma.source.findUnique({ where: { id: sourceId } });
  if (!source) throw new Error(`Source ${sourceId} not found`);

  const auth = await authorizedGoogleClient(source, PRODUCT);
  const calendar = google.calendar({ version: "v3", auth });
  const config = (source.config && typeof source.config === "object" ? source.config : {}) as Record<string, unknown>;
  const ownerEmail = typeof config.email === "string" && config.email ? config.email.toLowerCase() : null;
  const calendarIds = calendarIdsOf(config);
  const calendarsKey = [...calendarIds].sort().join(",");

  const newRun = (): CalendarRun => ({ calendar, sourceId, runId: ctx.runId, ownerEmail, toDelete: new Set() });
  const cursor = (source.syncCursor && typeof source.syncCursor === "object" ? source.syncCursor : {}) as CalendarCursor;
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue = cursor.calendarsKey !== calendarsKey || !Number.isFinite(fullSyncedAt) || Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  if (!fullDue) {
    try {
      return await incrementalSync(newRun(), calendarIds, cursor);
    } catch (err) {
      if (!(err instanceof SyncTokenExpired)) throw err;
    }
  }
  return fullSync(newRun(), calendarIds, calendarsKey);
};

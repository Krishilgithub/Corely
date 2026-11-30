/**
 * Outlook Calendar connector (CON-19, with CON-02/05/06/13 built in). Microsoft Graph, delegated
 * Calendars.ReadWrite (read for sync; write for the outlook.create_event action).
 *
 * Indexes the events of the person's default calendar from 90 days back to 180 days ahead, one document
 * per event (each occurrence of a recurring series is its own event in calendarView). Content: subject,
 * time, organizer, attendees with their responses, location, Teams/online meeting link and body.
 *
 * Full sync (first run, and daily so the window slides): /me/calendarView/delta?startDateTime&endDateTime,
 * all pages, then purgeUnseen. Incremental: the stored deltaLink; `@removed` and cancelled events are
 * deleted. An expired delta token falls back to a full sync. Delta pages can omit attendees/body for
 * some events; those are re-read in a $batch.
 * Access (CON-02): restricted to the organizer, the attendees and the connected account.
 */
import { prisma } from "@/lib/db";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { deleteDocuments, purgeUnseen, upsertDocument, type AccessPrincipal, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { normalizeEmail } from "@/lib/document-access";
import {
  cursorOf,
  DeltaExpiredError,
  GraphClient,
  graphClientForSource,
  htmlToText,
  loadMicrosoftSource,
  mapPool,
  mergeSyncCursor,
  MICROSOFT_PROVIDER,
} from "./microsoft-graph";
import { ensureGraphSubscriptionsQuietly } from "./microsoft-subscriptions";

export const WINDOW_PAST_DAYS = 90;
export const WINDOW_FUTURE_DAYS = 180;
export const FULL_RESYNC_MS = 24 * 3600_000;
const DAY = 86_400_000;
const CONCURRENCY = 3;
const PREFER = { Prefer: 'odata.maxpagesize=200, outlook.timezone="UTC", outlook.body-content-type="text"' };
const EVENT_FIELDS =
  "id,subject,body,bodyPreview,start,end,isAllDay,isCancelled,organizer,attendees,location,locations,onlineMeeting,onlineMeetingUrl,webLink,lastModifiedDateTime,type,seriesMasterId,showAs,sensitivity";

interface EmailAddress {
  name?: string | null;
  address?: string | null;
}

export interface GraphEvent {
  id: string;
  subject?: string | null;
  body?: { contentType?: string; content?: string | null } | null;
  bodyPreview?: string | null;
  start?: { dateTime?: string; timeZone?: string } | null;
  end?: { dateTime?: string; timeZone?: string } | null;
  isAllDay?: boolean | null;
  isCancelled?: boolean | null;
  organizer?: { emailAddress?: EmailAddress | null } | null;
  attendees?: Array<{ type?: string; emailAddress?: EmailAddress | null; status?: { response?: string } | null }> | null;
  location?: { displayName?: string | null } | null;
  locations?: Array<{ displayName?: string | null }> | null;
  onlineMeeting?: { joinUrl?: string | null } | null;
  onlineMeetingUrl?: string | null;
  webLink?: string | null;
  lastModifiedDateTime?: string | null;
  type?: string | null;
  seriesMasterId?: string | null;
  sensitivity?: string | null;
  "@removed"?: { reason?: string } | null;
}

export interface MsCalendarCursor {
  deltaLink?: string;
  fullSyncedAt?: string;
}

export function eventExternalId(eventId: string): string {
  return `event:${eventId}`;
}

// ── Mapping (pure) ────────────────────────────────────────────────────────────

/** Graph dateTime without offset ("2026-01-02T10:00:00.0000000") in the given zone; we ask for UTC. */
export function graphTime(t: { dateTime?: string; timeZone?: string } | null | undefined): Date | null {
  if (!t?.dateTime) return null;
  const zone = (t.timeZone ?? "UTC").toUpperCase();
  const hasOffset = /([zZ]|[+-]\d{2}:?\d{2})$/.test(t.dateTime);
  const iso = hasOffset || (zone !== "UTC" && zone !== "COORDINATED UNIVERSAL TIME") ? t.dateTime : `${t.dateTime.replace(/\.\d+$/, "")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function inWindow(event: GraphEvent, now = Date.now()): boolean {
  const start = graphTime(event.start);
  if (!start) return false;
  const end = graphTime(event.end) ?? start;
  return end.getTime() >= now - WINDOW_PAST_DAYS * DAY && start.getTime() <= now + WINDOW_FUTURE_DAYS * DAY;
}

function person(e: EmailAddress | null | undefined): string {
  if (!e) return "";
  if (e.name && e.address && e.name.toLowerCase() !== e.address.toLowerCase()) return `${e.name} <${e.address}>`;
  return e.name || e.address || "";
}

const RESPONSE: Record<string, string> = {
  accepted: "accepted",
  declined: "declined",
  tentativelyAccepted: "maybe",
  notResponded: "no response",
  none: "no response",
  organizer: "organizer",
};

function formatWhen(event: GraphEvent): string {
  const start = graphTime(event.start);
  const end = graphTime(event.end);
  if (!start) return "Unknown time";
  if (event.isAllDay) {
    const lastDay = end ? new Date(end.getTime() - DAY) : start; // end is exclusive
    const a = start.toISOString().slice(0, 10);
    const b = lastDay.toISOString().slice(0, 10);
    return a === b || lastDay < start ? `${a} (all day)` : `${a} to ${b} (all day)`;
  }
  const fmt = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 16)} UTC`;
  return end ? `${fmt(start)} to ${fmt(end)}` : fmt(start);
}

export function meetingLink(event: GraphEvent): string | null {
  return event.onlineMeeting?.joinUrl ?? event.onlineMeetingUrl ?? null;
}

export interface MsCalendarEventDocument {
  title: string;
  content: string;
  url: string | null;
  sourceUpdatedAt: Date | null;
  access: DocumentAccessInput;
  metadata: Record<string, unknown>;
}

export function buildEventDocument(event: GraphEvent, owner: { email: string | null; id: string | null }): MsCalendarEventDocument {
  const isPrivate = event.sensitivity === "private" || event.sensitivity === "confidential";
  const title = isPrivate ? "Private event" : event.subject?.trim() || "(No title)";
  const people = (event.attendees ?? []).filter(a => a.type !== "resource");
  const rooms = (event.attendees ?? []).filter(a => a.type === "resource").map(a => person(a.emailAddress)).filter(Boolean);
  const link = meetingLink(event);
  const start = graphTime(event.start);
  const end = graphTime(event.end);

  const lines = [`Event: ${title}`, `When: ${formatWhen(event)}`];
  if (event.type === "occurrence" || event.type === "exception") lines.push("Part of a recurring series");
  const organizer = person(event.organizer?.emailAddress);
  if (organizer) lines.push(`Organizer: ${organizer}`);
  if (people.length) {
    lines.push(
      `Attendees: ${people
        .map(a => `${person(a.emailAddress)}${a.type === "optional" ? " (optional)" : ""}${a.status?.response && RESPONSE[a.status.response] ? ` (${RESPONSE[a.status.response]})` : ""}`)
        .join("; ")}`
    );
  }
  const location = [event.location?.displayName, ...(event.locations ?? []).map(l => l.displayName), ...rooms]
    .filter((x, i, all): x is string => !!x && all.indexOf(x) === i)
    .join("; ");
  if (location) lines.push(`Location: ${location}`);
  if (link) lines.push(`Online meeting: ${link}`);
  if (!isPrivate) {
    const body = event.body?.content ? (event.body.contentType?.toLowerCase() === "html" ? htmlToText(event.body.content) : event.body.content.trim()) : event.bodyPreview?.trim();
    if (body) lines.push("", body);
  }

  const principals = new Map<string, AccessPrincipal>();
  const addEmail = (value: string | null | undefined) => {
    const e = normalizeEmail(value);
    if (e) principals.set(`email:${e}`, { type: "email", id: e });
  };
  addEmail(event.organizer?.emailAddress?.address);
  people.forEach(a => addEmail(a.emailAddress?.address));
  addEmail(owner.email);
  if (owner.id) principals.set(`ms:${owner.id}`, { type: "external_user", id: owner.id, provider: MICROSOFT_PROVIDER });

  return {
    title,
    content: lines.join("\n"),
    url: event.webLink ?? null,
    sourceUpdatedAt: event.lastModifiedDateTime ? new Date(event.lastModifiedDateTime) : null,
    // A private event is visible to the calendar owner only, like in Outlook.
    access: isPrivate ? { mode: "restricted", principals: [...principals.values()].filter(p => p.type === "external_user" || p.id === normalizeEmail(owner.email)) } : { mode: "restricted", principals: [...principals.values()] },
    metadata: {
      provider: MICROSOFT_PROVIDER,
      scopes: [],
      source_type: "microsoft_calendar",
      document_title: title,
      file_type: "calendar_event",
      url: event.webLink ?? null,
      event_id: event.id,
      series_master_id: event.seriesMasterId ?? null,
      start: start?.toISOString() ?? null,
      end: end?.toISOString() ?? null,
      all_day: !!event.isAllDay,
      attendee_count: people.length,
      conference_link: link,
    },
  };
}

// ── Sync ──────────────────────────────────────────────────────────────────────

interface CalendarRun {
  client: GraphClient;
  sourceId: string;
  runId: string;
  owner: { email: string | null; id: string | null };
  toDelete: Set<string>;
}

/** Delta pages may carry only some properties; re-read events missing the ones we index. */
async function completeEvents(client: GraphClient, events: GraphEvent[]): Promise<GraphEvent[]> {
  const partial = events.filter(e => e.attendees === undefined || e.organizer === undefined);
  if (!partial.length) return events;
  const responses = await client.batch(
    partial.map(e => ({
      id: e.id,
      method: "GET" as const,
      url: `/me/events/${encodeURIComponent(e.id)}?$select=${EVENT_FIELDS}`,
      headers: { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' },
    }))
  );
  return events.map(e => {
    const r = responses.get(e.id);
    return r?.status === 200 && r.body ? { ...e, ...(r.body as GraphEvent) } : e;
  });
}

async function indexEvent(run: CalendarRun, event: GraphEvent) {
  const externalId = eventExternalId(event.id);
  if (event["@removed"] || event.isCancelled || !inWindow(event)) {
    run.toDelete.add(externalId);
    return;
  }
  const doc = buildEventDocument(event, run.owner);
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

async function walk(run: CalendarRun, url: string): Promise<string | null> {
  return run.client.delta<GraphEvent>(
    url,
    async items => {
      const removed = items.filter(e => e["@removed"]);
      removed.forEach(e => run.toDelete.add(eventExternalId(e.id)));
      const live = await completeEvents(run.client, items.filter(e => !e["@removed"] && e.id));
      await mapPool(live, CONCURRENCY, e => indexEvent(run, e));
    },
    PREFER
  );
}

export function initialDeltaUrl(now = Date.now()): string {
  const start = new Date(now - WINDOW_PAST_DAYS * DAY).toISOString();
  const end = new Date(now + WINDOW_FUTURE_DAYS * DAY).toISOString();
  return `/me/calendarView/delta?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
}

export const syncMicrosoftCalendar: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult> => {
  const source = await loadMicrosoftSource(sourceId, "microsoft_calendar");
  const client = await graphClientForSource(source);
  const me = await client.get<{ id: string; mail?: string | null; userPrincipalName?: string | null }>("/me?$select=id,mail,userPrincipalName");
  const owner = { email: normalizeEmail(me.mail) ?? normalizeEmail(me.userPrincipalName), id: me.id };
  const newRun = (): CalendarRun => ({ client, sourceId, runId: ctx.runId, owner, toDelete: new Set() });

  const cursor = cursorOf<MsCalendarCursor>(source);
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue = !cursor.deltaLink || !Number.isFinite(fullSyncedAt) || Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  let done = false;
  if (!fullDue) {
    const run = newRun();
    try {
      const link = await walk(run, cursor.deltaLink!);
      // Retry events whose embedding failed last time.
      const failed = await prisma.document.findMany({ where: { sourceId, indexStatus: "failed" }, select: { externalId: true }, take: 200 });
      const ids = failed.map(f => f.externalId.replace(/^event:/, ""));
      if (ids.length) {
        const responses = await client.batch(
          ids.map(id => ({ id, method: "GET" as const, url: `/me/events/${encodeURIComponent(id)}?$select=${EVENT_FIELDS}`, headers: { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' } }))
        );
        for (const id of ids) {
          const r = responses.get(id);
          if (r?.status === 200 && r.body) await indexEvent(run, r.body as GraphEvent);
          else if (r?.status === 404) run.toDelete.add(eventExternalId(id));
        }
      }
      if (run.toDelete.size) await deleteDocuments({ runId: ctx.runId, sourceId, externalIds: [...run.toDelete] });
      await mergeSyncCursor(sourceId, { deltaLink: link ?? cursor.deltaLink });
      done = true;
    } catch (err) {
      if (!(err instanceof DeltaExpiredError)) throw err;
    }
  }
  if (!done) {
    const run = newRun();
    const link = await walk(run, initialDeltaUrl());
    await purgeUnseen({ runId: ctx.runId, sourceId });
    await mergeSyncCursor(sourceId, { deltaLink: link ?? undefined, fullSyncedAt: new Date().toISOString() });
  }
  await ensureGraphSubscriptionsQuietly(client, source, ["me/events"]);
  return {};
};

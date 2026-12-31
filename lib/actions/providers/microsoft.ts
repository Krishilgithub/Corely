/**
 * Microsoft 365 actions, sent through Microsoft Graph with the ACTING person's own connection (delegated
 * tokens act as the user who connected), so mail is sent from their mailbox, Teams messages are posted
 * as them and events land in their calendar. All need an approval by default.
 *
 *   outlook.send_mail           Mail.Send            (requested by the Outlook connect)
 *   teams.post_channel_message  ChannelMessage.Send  (requested by the Teams connect)
 *   outlook.create_event        Calendars.ReadWrite  (requested by the Outlook Calendar connect)
 *
 * Sources connected without the scope (scopes are stored on Source.config.scopes) must reconnect.
 * Writes are retried only on 429/503 (Graph did not act), never on other errors, so nothing is sent twice.
 * https://learn.microsoft.com/graph/api/user-sendmail · chatmessage-post · user-post-events
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  GraphError,
  graphClientForSource,
  hasAllScopes,
  MicrosoftAdminConsentError,
  MicrosoftConfigError,
  MicrosoftReconnectError,
  type GraphClient,
  type MicrosoftSourceType,
} from "@/modules/sources/connectors/microsoft-graph";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Teams channel ids: "19:<id>@thread.tacv2" (or the older @thread.skype). */
const CHANNEL_RE = /^19:[\w.-]+@thread\.(tacv2|skype)$/i;
/** Local date-time without offset: 2026-12-01T09:30 or 2026-12-01T09:30:00. */
const LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
export const MAX_MAIL_RECIPIENTS = 10;
export const MAX_ATTENDEES = 20;

interface Requirement {
  type: MicrosoftSourceType;
  product: string;
  scope: string;
}

const OUTLOOK_SEND: Requirement = { type: "microsoft_outlook", product: "Outlook", scope: "Mail.Send" };
const TEAMS_POST: Requirement = { type: "microsoft_teams", product: "Microsoft Teams", scope: "ChannelMessage.Send" };
const CALENDAR_WRITE: Requirement = { type: "microsoft_calendar", product: "Outlook Calendar", scope: "Calendars.ReadWrite" };

function scopesOf(config: unknown): string[] {
  const scopes = (config as { scopes?: unknown } | null)?.scopes;
  return Array.isArray(scopes) ? scopes.filter((s): s is string => typeof s === "string") : [];
}

/** The actor's own source for this product: one with the write scope first. */
async function findSource(workspaceId: string, userId: string, req: Requirement) {
  const sources = await prisma.source.findMany({
    where: { workspaceId, userId, type: req.type, refreshToken: { not: null } },
    orderBy: { createdAt: "asc" },
  });
  const writable = sources.find((s) => hasAllScopes(scopesOf(s.config), [req.scope]));
  return { source: writable ?? null, anyConnected: sources.length > 0 };
}

function availabilityFor(req: Requirement) {
  return async (workspaceId: string, actorId: string): Promise<ActionAvailability> => {
    const { source, anyConnected } = await findSource(workspaceId, actorId, req);
    if (source) return { available: true };
    if (!anyConnected) return { available: false, reason: `Connect ${req.product} first (your own account)`, href: "/dashboard/sources" };
    return { available: false, reason: `Reconnect ${req.product} to allow this (${req.scope})`, href: "/dashboard/sources" };
  };
}

async function clientFor(ctx: ActionContext, req: Requirement): Promise<GraphClient> {
  const { source, anyConnected } = await findSource(ctx.workspaceId, ctx.actor.id, req);
  if (!source) {
    throw new PermanentActionError(
      anyConnected
        ? `Noviant can't do this in ${req.product} yet: reconnect ${req.product} from Sources to grant ${req.scope}.`
        : `Connect your ${req.product} account from Sources first: Noviant acts as you.`
    );
  }
  try {
    return await graphClientForSource(source, { fetch: ctx.fetch, signal: ctx.signal, retryOn: [429, 503] });
  } catch (err) {
    throw toPermanent(err, req) ?? err;
  }
}

/** Auth, consent and 4xx answers become clear permanent errors; others are left to the step's retry policy. */
function toPermanent(err: unknown, req: Requirement): PermanentActionError | null {
  if (err instanceof MicrosoftReconnectError || err instanceof MicrosoftConfigError || err instanceof MicrosoftAdminConsentError) {
    return new PermanentActionError(err.message);
  }
  if (err instanceof GraphError) {
    if (err.status === 401) return new PermanentActionError(`${req.product} access is no longer valid. Reconnect ${req.product} from Sources.`);
    if (err.status === 403) {
      return new PermanentActionError(`${req.product} refused: the connection lacks ${req.scope} or you don't have access there. Reconnect ${req.product} from Sources, or check your access in ${req.product}.`);
    }
    if (err.status === 404) return new PermanentActionError(`${req.product} couldn't find that ${req === TEAMS_POST ? "team, channel or message" : "item"}.`);
    if (err.status >= 400 && err.status < 500 && err.status !== 429) return new PermanentActionError(`${req.product} rejected the request: ${err.message.replace(/^Microsoft Graph \d+\s*/, "")}`);
  }
  return null;
}

async function guarded<T>(req: Requirement, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toPermanent(err, req) ?? err;
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Plain text → safe HTML paragraphs (nothing the author typed is interpreted as markup). */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function recipientList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/[,;\s]+/) : [];
  return [...new Set(raw.map((r) => r.trim().toLowerCase()).filter(Boolean))];
}

const recipients = (max: number, required: boolean) => {
  const list = z.array(z.string().regex(EMAIL_RE, "One of the addresses isn't valid.")).max(max, `At most ${max} addresses.`);
  return z.preprocess(recipientList, required ? list.min(1, "Add at least one recipient.") : list);
};

// ── outlook.send_mail ─────────────────────────────────────────────────────────

export function sendMailPayload(i: { to: string[]; cc?: string[]; subject: string; body: string }) {
  const address = (a: string) => ({ emailAddress: { address: a } });
  return {
    message: {
      subject: i.subject,
      body: { contentType: "Text", content: i.body },
      toRecipients: i.to.map(address),
      ...(i.cc?.length ? { ccRecipients: i.cc.map(address) } : {}),
    },
    saveToSentItems: true,
  };
}

const sendMail = defineAction({
  type: "outlook.send_mail",
  provider: "outlook",
  label: "Send an Outlook email",
  description: `Send a plain-text email from your own Outlook mailbox to up to ${MAX_MAIL_RECIPIENTS} addresses.`,
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    to: recipients(MAX_MAIL_RECIPIENTS, true).meta({ title: "To", description: "Addresses separated by commas" }),
    cc: recipients(MAX_MAIL_RECIPIENTS, false).optional().meta({ title: "Cc", description: "Optional, separated by commas" }),
    subject: z
      .string()
      .trim()
      .min(1, "Write a subject.")
      .max(255)
      .refine((s) => !/[\r\n]/.test(s), "The subject must be one line.")
      .meta({ title: "Subject" }),
    body: z.string().trim().min(1, "Write the message.").max(50_000).meta({ title: "Message", widget: "textarea" }),
  }),
  summarize: (i) => `Email ${i.to.join(", ")}${i.cc?.length ? ` (cc ${i.cc.join(", ")})` : ""} from your Outlook: “${i.subject.slice(0, 120)}”`,
  availability: availabilityFor(OUTLOOK_SEND),
  run: async (ctx, i) =>
    guarded(OUTLOOK_SEND, async () => {
      const client = await clientFor(ctx, OUTLOOK_SEND);
      await client.post("/me/sendMail", sendMailPayload(i));
      return { sent: true, recipients: i.to.length + (i.cc?.length ?? 0) };
    }),
});

// ── teams.post_channel_message ───────────────────────────────────────────────

export function channelMessagePayload(text: string) {
  return { body: { contentType: "html", content: textToHtml(text) } };
}

const postChannelMessage = defineAction({
  type: "teams.post_channel_message",
  provider: "teams",
  label: "Post a Teams channel message",
  description: "Post a message (or a reply in a thread) to a Microsoft Teams channel, as you.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    teamId: z.string().trim().regex(GUID_RE, "Use the team ID (a GUID).").meta({ title: "Team ID" }),
    channelId: z.string().trim().regex(CHANNEL_RE, "Use the channel ID, e.g. 19:abc…@thread.tacv2.").meta({ title: "Channel ID" }),
    text: z.string().trim().min(1, "Write the message.").max(20_000).meta({ title: "Message", widget: "textarea" }),
    replyToMessageId: z
      .string()
      .trim()
      .regex(/^\d{6,20}$/, "Use the ID of the thread's first message.")
      .optional()
      .meta({ title: "Reply in thread", description: "ID of the thread's first message" }),
  }),
  summarize: (i) => `Post to a Teams channel${i.replyToMessageId ? " (in a thread)" : ""} as you: “${i.text.slice(0, 140)}${i.text.length > 140 ? "…" : ""}”`,
  availability: availabilityFor(TEAMS_POST),
  run: async (ctx, i) =>
    guarded(TEAMS_POST, async () => {
      const client = await clientFor(ctx, TEAMS_POST);
      const base = `/teams/${encodeURIComponent(i.teamId)}/channels/${encodeURIComponent(i.channelId)}/messages`;
      const url = i.replyToMessageId ? `${base}/${encodeURIComponent(i.replyToMessageId)}/replies` : base;
      const res = await client.post<{ id?: string; webUrl?: string }>(url, channelMessagePayload(i.text));
      return { messageId: res.id ?? null, url: res.webUrl ?? null };
    }),
});

// ── outlook.create_event ─────────────────────────────────────────────────────

export function createEventPayload(i: {
  subject: string;
  start: string;
  end: string;
  timeZone: string;
  attendees?: string[];
  location?: string;
  body?: string;
  online?: boolean;
}) {
  return {
    subject: i.subject,
    start: { dateTime: i.start, timeZone: i.timeZone },
    end: { dateTime: i.end, timeZone: i.timeZone },
    ...(i.body ? { body: { contentType: "Text", content: i.body } } : {}),
    ...(i.location ? { location: { displayName: i.location } } : {}),
    ...(i.attendees?.length ? { attendees: i.attendees.map((a) => ({ emailAddress: { address: a }, type: "required" })) } : {}),
    ...(i.online ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" } : {}),
  };
}

const createEvent = defineAction({
  type: "outlook.create_event",
  provider: "outlook",
  label: "Create an Outlook Calendar event",
  description: "Create an event in your own Outlook calendar; attendees get an invitation.",
  external: true,
  requiresApproval: true,
  // Graph dedupes event creation by transactionId (we send ctx.idempotencyKey).
  idempotent: true,
  askable: true,
  input: z
    .object({
      subject: z.string().trim().min(1, "Give the event a title.").max(255).meta({ title: "Title" }),
      start: z.string().trim().regex(LOCAL_DATETIME_RE, "Use YYYY-MM-DDTHH:MM.").meta({ title: "Start", description: "YYYY-MM-DDTHH:MM, in the time zone below" }),
      end: z.string().trim().regex(LOCAL_DATETIME_RE, "Use YYYY-MM-DDTHH:MM.").meta({ title: "End", description: "YYYY-MM-DDTHH:MM" }),
      timeZone: z
        .string()
        .trim()
        .max(64)
        .regex(/^[A-Za-z][\w/+\- ().]*$/, "Use a time zone name, e.g. Europe/London or UTC.")
        .default("UTC")
        .meta({ title: "Time zone", description: "e.g. UTC, Europe/London, Asia/Kolkata" }),
      attendees: recipients(MAX_ATTENDEES, false).optional().meta({ title: "Attendees", description: "Emails separated by commas" }),
      location: z.string().trim().max(255).optional().meta({ title: "Location" }),
      body: z.string().trim().max(20_000).optional().meta({ title: "Description", widget: "textarea" }),
      online: z.coerce.boolean().optional().meta({ title: "Teams meeting", description: "Add a Teams meeting link" }),
    })
    .refine((i) => i.end > i.start, { message: "The end must be after the start.", path: ["end"] }),
  summarize: (i) =>
    `Create “${i.subject.slice(0, 120)}” in your Outlook calendar, ${i.start.replace("T", " ")} to ${i.end.replace("T", " ")} (${i.timeZone})${i.attendees?.length ? `, inviting ${i.attendees.join(", ")}` : ""}`,
  availability: availabilityFor(CALENDAR_WRITE),
  run: async (ctx, i) =>
    guarded(CALENDAR_WRITE, async () => {
      const client = await clientFor(ctx, CALENDAR_WRITE);
      const payload = { ...createEventPayload(i), ...(ctx.idempotencyKey ? { transactionId: ctx.idempotencyKey } : {}) };
      const res = await client.post<{ id?: string; webLink?: string; onlineMeeting?: { joinUrl?: string } | null }>("/me/events", payload);
      return { eventId: res.id ?? null, url: res.webLink ?? null, joinUrl: res.onlineMeeting?.joinUrl ?? null };
    }),
});

export const microsoftActions: AnyActionDefinition[] = [sendMail, postChannelMessage, createEvent];

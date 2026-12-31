/**
 * HubSpot records → readable Noviant documents, and HubSpot ownership → document access (CON-19).
 *
 * Pure functions (no I/O) so they can be tested on their own; hubspot.ts fetches and writes.
 *
 * Access (honest approximation, see learning/41-crm.md): HubSpot decides record visibility with each
 * user's permission set ("Everything", "Team only", "Owned only"), which the API does not expose. We
 * mirror the narrowest common reading:
 *   - a record with an owner (hubspot_owner_id) or a team (hubspot_team_id) is `restricted` to its
 *     owner and every member of the owner's teams and of the record's team, as email principals plus
 *     `external_user` (provider "hubspot", HubSpot user id). The person who connected HubSpot (the
 *     source owner) always sees everything.
 *   - a record with neither → `source` (anyone who can see the HubSpot source in Noviant).
 * People with "Everything" access in HubSpot therefore see less in Noviant than in HubSpot, never more.
 * An admin can widen a source to `source` mode for every record with Source.config.accessMode = "source".
 */
import { htmlToText } from "@/lib/email";
import type { AccessPrincipal, DocumentAccessInput } from "@/modules/sources/pipeline";

export const HUBSPOT = "hubspot";

export type HubSpotKind = "companies" | "contacts" | "deals" | "tickets" | "notes" | "emails" | "calls" | "meetings";
export const HUBSPOT_KINDS: HubSpotKind[] = ["companies", "contacts", "deals", "tickets", "notes", "emails", "calls", "meetings"];
export type HubSpotEngagementKind = "notes" | "emails" | "calls" | "meetings";
export const ENGAGEMENT_KINDS: HubSpotEngagementKind[] = ["notes", "emails", "calls", "meetings"];
/** Record kinds that other documents point to ("Related to: Deal Acme renewal"). */
export type HubSpotRecordKind = "companies" | "contacts" | "deals" | "tickets";

export interface HubSpotKindInfo {
  /** HubSpot object type id, used in record URLs and the generic webhook format. */
  objectTypeId: string;
  /** The "last modified" property the CRM search API sorts and filters on. */
  modified: string;
  /** Properties read for the document. */
  properties: string[];
  /** Scope that must be granted to read this kind (besides the required ones). */
  scope?: string;
  fileType: string;
}

const COMMON = ["hubspot_owner_id", "hubspot_team_id", "createdate", "hs_createdate"];

export const KIND_INFO: Record<HubSpotKind, HubSpotKindInfo> = {
  companies: {
    objectTypeId: "0-2",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_company",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "name", "domain", "website", "industry", "type", "lifecyclestage", "phone", "city", "state",
      "country", "numberofemployees", "annualrevenue", "description", "notes_last_updated", "hs_lastactivitydate",
    ],
  },
  contacts: {
    objectTypeId: "0-1",
    modified: "lastmodifieddate",
    fileType: "hubspot_contact",
    properties: [
      ...COMMON, "lastmodifieddate", "firstname", "lastname", "email", "phone", "mobilephone", "jobtitle", "company", "lifecyclestage",
      "hs_lead_status", "city", "country", "notes_last_updated", "hs_lastactivitydate",
    ],
  },
  deals: {
    objectTypeId: "0-3",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_deal",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "dealname", "pipeline", "dealstage", "amount", "deal_currency_code", "closedate", "dealtype",
      "description", "hs_next_step", "hs_priority", "hs_deal_stage_probability", "notes_last_updated", "hs_lastactivitydate",
      "hs_is_closed_won", "hs_is_closed",
    ],
  },
  tickets: {
    objectTypeId: "0-5",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_ticket",
    scope: "tickets",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "subject", "content", "hs_pipeline", "hs_pipeline_stage", "hs_ticket_priority",
      "hs_ticket_category", "source_type", "closed_date", "notes_last_updated",
    ],
  },
  notes: {
    objectTypeId: "0-46",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_note",
    properties: [...COMMON, "hs_lastmodifieddate", "hs_timestamp", "hs_note_body"],
  },
  emails: {
    objectTypeId: "0-49",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_email",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "hs_timestamp", "hs_email_subject", "hs_email_text", "hs_email_html", "hs_email_direction",
      "hs_email_status", "hs_email_from_email", "hs_email_from_firstname", "hs_email_from_lastname", "hs_email_to_email",
    ],
  },
  calls: {
    objectTypeId: "0-48",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_call",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "hs_timestamp", "hs_call_title", "hs_call_body", "hs_call_direction", "hs_call_disposition",
      "hs_call_duration", "hs_call_status",
    ],
  },
  meetings: {
    objectTypeId: "0-47",
    modified: "hs_lastmodifieddate",
    fileType: "hubspot_meeting",
    properties: [
      ...COMMON, "hs_lastmodifieddate", "hs_timestamp", "hs_meeting_title", "hs_meeting_body", "hs_internal_meeting_notes",
      "hs_meeting_start_time", "hs_meeting_end_time", "hs_meeting_outcome", "hs_meeting_location",
    ],
  },
};

const TYPE_ID_TO_KIND = new Map(Object.entries(KIND_INFO).map(([k, v]) => [v.objectTypeId, k as HubSpotKind]));
const SINGULAR_TO_KIND: Record<string, HubSpotKind> = {
  company: "companies",
  contact: "contacts",
  deal: "deals",
  ticket: "tickets",
  note: "notes",
  email: "emails",
  call: "calls",
  meeting: "meetings",
};

/** "0-3" / "deal" / "deals" → "deals". */
export function hubspotKindOf(value: string | null | undefined): HubSpotKind | null {
  if (!value) return null;
  const v = value.toLowerCase();
  return TYPE_ID_TO_KIND.get(v) ?? SINGULAR_TO_KIND[v] ?? ((HUBSPOT_KINDS as string[]).includes(v) ? (v as HubSpotKind) : null);
}

/** Document external id. */
export const hubspotExternalId = (kind: HubSpotKind, id: string) => `hubspot-${kind}-${id}`;

/** Which associations each kind's document shows. */
export const ASSOCIATIONS: Record<HubSpotKind, Array<HubSpotRecordKind | "notes">> = {
  companies: ["contacts", "deals"],
  contacts: ["companies", "deals"],
  deals: ["companies", "contacts", "notes"],
  tickets: ["companies", "contacts", "deals", "notes"],
  notes: ["companies", "contacts", "deals", "tickets"],
  emails: ["companies", "contacts", "deals", "tickets"],
  calls: ["companies", "contacts", "deals", "tickets"],
  meetings: ["companies", "contacts", "deals", "tickets"],
};

/** Properties read for the names of associated records. */
export const NAME_PROPERTIES: Record<HubSpotRecordKind, string[]> = {
  companies: ["name", "domain"],
  contacts: ["firstname", "lastname", "email"],
  deals: ["dealname"],
  tickets: ["subject"],
};

// ── Types ────────────────────────────────────────────────────────────────────

export type Props = Record<string, string | null | undefined>;

export interface HubSpotRecord {
  id: string;
  properties: Props;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
}

export interface HubSpotOwner {
  id: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  userId?: number | null;
  archived?: boolean;
  teams?: Array<{ id: string; name?: string; primary?: boolean }>;
}

export interface HubSpotStage {
  label: string;
  pipelineLabel?: string;
  probability?: number | null;
}

export interface RelatedRecord {
  kind: HubSpotRecordKind;
  id: string;
  name: string;
}

export interface RelatedNote {
  id: string;
  timestamp?: string | null;
  ownerId?: string | null;
  body: string;
}

export interface RenderContext {
  portalId: string;
  owners: Map<string, HubSpotOwner>;
  /** Keyed by `${object}:${pipelineId}:${stageId}` and `${object}::${stageId}` (object "deals" or "tickets"). */
  stages: Map<string, HubSpotStage>;
  /** Pipeline labels keyed by `${object}:${pipelineId}`. */
  pipelines: Map<string, string>;
}

export interface Rendered {
  title: string;
  content: string;
  url: string;
}

// ── Formatting ───────────────────────────────────────────────────────────────

const MAX_NOTE_CHARS = 2_000;
const MAX_BODY_CHARS = 50_000;
const MAX_RELATED = 25;

export function day(value: string | null | undefined): string {
  if (!value) return "";
  const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "";
}

/** HubSpot dates as Date (ISO strings or epoch-ms strings). */
export function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function money(amount: string | null | undefined, currency: string | null | undefined): string | null {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = Number(amount);
  const text = Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : amount;
  return currency ? `${text} ${currency}` : text;
}

/** HubSpot rich text (notes, call bodies, email HTML) → plain text. */
export function plain(html: string | null | undefined, max = MAX_BODY_CHARS): string {
  if (!html) return "";
  const text = /<[a-z][\s\S]*>/i.test(html) ? htmlToText(html) : html.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const titleCase = (v: string | null | undefined) =>
  v ? v.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : "";

export function ownerLabel(ctx: RenderContext, ownerId: string | null | undefined): string | null {
  if (!ownerId) return null;
  const o = ctx.owners.get(ownerId);
  if (!o) return `Owner ${ownerId}`;
  const name = [o.firstName, o.lastName].filter(Boolean).join(" ").trim();
  if (name && o.email) return `${name} (${o.email})`;
  return name || o.email || `Owner ${ownerId}`;
}

function stageOf(ctx: RenderContext, object: "deals" | "tickets", pipelineId: string | null | undefined, stageId: string | null | undefined): HubSpotStage | null {
  if (!stageId) return null;
  return ctx.stages.get(`${object}:${pipelineId ?? ""}:${stageId}`) ?? ctx.stages.get(`${object}::${stageId}`) ?? { label: stageId };
}

export function recordUrl(portalId: string, kind: HubSpotKind, id: string): string {
  return `https://app.hubspot.com/contacts/${encodeURIComponent(portalId)}/record/${KIND_INFO[kind].objectTypeId}/${encodeURIComponent(id)}`;
}

export function contactName(p: Props): string {
  const name = [p.firstname, p.lastname].filter(Boolean).join(" ").trim();
  return name || p.email || "";
}

/** Display name of a record of `kind` from its properties. */
export function recordName(kind: HubSpotRecordKind, p: Props, id: string): string {
  switch (kind) {
    case "companies":
      return p.name || p.domain || `Company ${id}`;
    case "contacts": {
      const name = contactName(p);
      return name ? (p.email && name !== p.email ? `${name} (${p.email})` : name) : `Contact ${id}`;
    }
    case "deals":
      return p.dealname || `Deal ${id}`;
    case "tickets":
      return p.subject || `Ticket ${id}`;
  }
}

const KIND_LABEL: Record<HubSpotRecordKind, string> = { companies: "Companies", contacts: "Contacts", deals: "Deals", tickets: "Tickets" };

function relatedLines(related: RelatedRecord[], kinds: HubSpotRecordKind[]): string[] {
  const lines: string[] = [];
  for (const kind of kinds) {
    const names = related.filter(r => r.kind === kind).map(r => r.name);
    if (names.length === 0) continue;
    const shown = names.slice(0, MAX_RELATED).join(", ");
    lines.push(`${KIND_LABEL[kind]}: ${shown}${names.length > MAX_RELATED ? ` and ${names.length - MAX_RELATED} more` : ""}`);
  }
  return lines;
}

function notesBlock(ctx: RenderContext, notes: RelatedNote[]): string[] {
  const shown = [...notes]
    .filter(n => n.body.trim())
    .sort((a, b) => (toDate(b.timestamp)?.getTime() ?? 0) - (toDate(a.timestamp)?.getTime() ?? 0))
    .slice(0, 10);
  if (shown.length === 0) return [];
  return [
    "",
    `Related notes (${notes.length}${notes.length > shown.length ? `, latest ${shown.length} shown` : ""}):`,
    ...shown.map(n => {
      const who = ownerLabel(ctx, n.ownerId)?.replace(/\s*\(.*\)$/, "");
      const body = plain(n.body, MAX_NOTE_CHARS).replace(/\n{2,}/g, "\n");
      return `[${day(n.timestamp) || "undated"}]${who ? ` ${who}:` : ""} ${body}`;
    }),
  ];
}

const join = (lines: Array<string | null | undefined | false>) => lines.filter((l): l is string => typeof l === "string").join("\n");

// ── Records ──────────────────────────────────────────────────────────────────

export function renderCompany(r: HubSpotRecord, related: RelatedRecord[], ctx: RenderContext): Rendered {
  const p = r.properties;
  const name = recordName("companies", p, r.id);
  const location = [p.city, p.state, p.country].filter(Boolean).join(", ");
  return {
    title: `Company: ${name}`,
    url: recordUrl(ctx.portalId, "companies", r.id),
    content: join([
      `Company: ${name}`,
      p.domain ? `Domain: ${p.domain}` : null,
      p.website && p.website !== p.domain ? `Website: ${p.website}` : null,
      p.industry ? `Industry: ${titleCase(p.industry)}` : null,
      p.type ? `Type: ${titleCase(p.type)}` : null,
      p.lifecyclestage ? `Lifecycle stage: ${titleCase(p.lifecyclestage)}` : null,
      `Owner: ${ownerLabel(ctx, p.hubspot_owner_id) ?? "Unassigned"}`,
      location ? `Location: ${location}` : null,
      p.numberofemployees ? `Employees: ${p.numberofemployees}` : null,
      p.annualrevenue ? `Annual revenue: ${money(p.annualrevenue, null)}` : null,
      p.phone ? `Phone: ${p.phone}` : null,
      lastActivity(p),
      ...relatedLines(related, ["deals", "contacts"]),
      p.description?.trim() ? `\nDescription:\n${plain(p.description)}` : null,
    ]),
  };
}

function lastActivity(p: Props): string | null {
  const d = day(p.hs_lastactivitydate) || day(p.notes_last_updated);
  return d ? `Last activity: ${d}` : null;
}

export function renderContact(r: HubSpotRecord, related: RelatedRecord[], ctx: RenderContext): Rendered {
  const p = r.properties;
  const name = contactName(p) || `Contact ${r.id}`;
  const location = [p.city, p.country].filter(Boolean).join(", ");
  return {
    title: `Contact: ${name}`,
    url: recordUrl(ctx.portalId, "contacts", r.id),
    content: join([
      `Contact: ${name}`,
      p.jobtitle ? `Job title: ${p.jobtitle}` : null,
      p.company ? `Company: ${p.company}` : null,
      p.email ? `Email: ${p.email}` : null,
      p.phone ? `Phone: ${p.phone}` : null,
      p.mobilephone ? `Mobile: ${p.mobilephone}` : null,
      p.lifecyclestage ? `Lifecycle stage: ${titleCase(p.lifecyclestage)}` : null,
      p.hs_lead_status ? `Lead status: ${titleCase(p.hs_lead_status)}` : null,
      `Owner: ${ownerLabel(ctx, p.hubspot_owner_id) ?? "Unassigned"}`,
      location ? `Location: ${location}` : null,
      lastActivity(p),
      ...relatedLines(related, ["companies", "deals"]),
    ]),
  };
}

export function renderDeal(r: HubSpotRecord, related: RelatedRecord[], notes: RelatedNote[], ctx: RenderContext): Rendered {
  const p = r.properties;
  const name = recordName("deals", p, r.id);
  const stage = stageOf(ctx, "deals", p.pipeline, p.dealstage);
  const pipeline = p.pipeline ? ctx.pipelines.get(`deals:${p.pipeline}`) ?? stage?.pipelineLabel ?? p.pipeline : null;
  const probability = p.hs_deal_stage_probability ?? (stage?.probability != null ? String(stage.probability) : null);
  const pct = probability !== null && probability !== undefined && probability !== "" ? `${Math.round(Number(probability) * 100)}%` : null;
  const status = p.hs_is_closed_won === "true" ? "Closed won" : p.hs_is_closed === "true" ? "Closed lost" : null;
  return {
    title: `Deal: ${name}`,
    url: recordUrl(ctx.portalId, "deals", r.id),
    content: join([
      `Deal: ${name}`,
      pipeline ? `Pipeline: ${pipeline}` : null,
      `Stage: ${stage?.label ?? "Unknown"}${pct && pct !== "NaN%" ? ` (${pct} probability)` : ""}${status ? ` · ${status}` : ""}`,
      `Amount: ${money(p.amount, p.deal_currency_code) ?? "Not set"}`,
      `Close date: ${day(p.closedate) || "Not set"}`,
      `Owner: ${ownerLabel(ctx, p.hubspot_owner_id) ?? "Unassigned"}`,
      lastActivity(p),
      p.dealtype ? `Deal type: ${titleCase(p.dealtype)}` : null,
      p.hs_priority ? `Priority: ${titleCase(p.hs_priority)}` : null,
      p.hs_next_step ? `Next step: ${p.hs_next_step}` : null,
      day(p.createdate) ? `Created: ${day(p.createdate)}` : null,
      ...relatedLines(related, ["companies", "contacts"]),
      p.description?.trim() ? `\nDescription:\n${plain(p.description)}` : null,
      ...notesBlock(ctx, notes),
    ]),
  };
}

export function renderTicket(r: HubSpotRecord, related: RelatedRecord[], notes: RelatedNote[], ctx: RenderContext): Rendered {
  const p = r.properties;
  const name = recordName("tickets", p, r.id);
  const stage = stageOf(ctx, "tickets", p.hs_pipeline, p.hs_pipeline_stage);
  const pipeline = p.hs_pipeline ? ctx.pipelines.get(`tickets:${p.hs_pipeline}`) ?? stage?.pipelineLabel ?? p.hs_pipeline : null;
  return {
    title: `Ticket: ${name}`,
    url: recordUrl(ctx.portalId, "tickets", r.id),
    content: join([
      `Ticket: ${name}`,
      pipeline ? `Pipeline: ${pipeline}` : null,
      `Status: ${stage?.label ?? "Unknown"}`,
      p.hs_ticket_priority ? `Priority: ${titleCase(p.hs_ticket_priority)}` : null,
      p.hs_ticket_category ? `Category: ${titleCase(p.hs_ticket_category)}` : null,
      p.source_type ? `Source: ${titleCase(p.source_type)}` : null,
      `Owner: ${ownerLabel(ctx, p.hubspot_owner_id) ?? "Unassigned"}`,
      day(p.createdate) ? `Opened: ${day(p.createdate)}` : null,
      day(p.closed_date) ? `Closed: ${day(p.closed_date)}` : null,
      ...relatedLines(related, ["companies", "contacts", "deals"]),
      p.content?.trim() ? `\nDescription:\n${plain(p.content)}` : null,
      ...notesBlock(ctx, notes),
    ]),
  };
}

// ── Engagements ──────────────────────────────────────────────────────────────

/** The record page an engagement opens on: its first deal, ticket, company or contact. */
function engagementUrl(related: RelatedRecord[], ctx: RenderContext): string {
  for (const kind of ["deals", "tickets", "companies", "contacts"] as HubSpotRecordKind[]) {
    const first = related.find(r => r.kind === kind);
    if (first) return recordUrl(ctx.portalId, kind, first.id);
  }
  return `https://app.hubspot.com/contacts/${encodeURIComponent(ctx.portalId)}`;
}

function relatedTo(related: RelatedRecord[]): string | null {
  const lines = relatedLines(related, ["deals", "tickets", "companies", "contacts"]);
  return lines.length ? `Related to:\n${lines.map(l => `  ${l}`).join("\n")}` : null;
}

function duration(ms: string | null | undefined): string | null {
  const n = Number(ms);
  if (!ms || !Number.isFinite(n) || n <= 0) return null;
  const s = Math.round(n / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function firstWords(text: string, n = 8): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  return words.slice(0, n).join(" ") + (words.length > n ? "…" : "");
}

function subjectFor(related: RelatedRecord[]): string {
  const main = related.find(r => r.kind === "deals") ?? related.find(r => r.kind === "tickets") ?? related.find(r => r.kind === "companies") ?? related.find(r => r.kind === "contacts");
  return main ? main.name : "";
}

export function renderEngagement(kind: HubSpotEngagementKind, r: HubSpotRecord, related: RelatedRecord[], ctx: RenderContext): Rendered {
  const p = r.properties;
  const when = day(p.hs_timestamp) || day(p.createdate);
  const owner = ownerLabel(ctx, p.hubspot_owner_id);
  const about = subjectFor(related);
  const url = engagementUrl(related, ctx);
  switch (kind) {
    case "notes": {
      const body = plain(p.hs_note_body);
      return {
        title: `Note${about ? ` on ${about}` : ""}${when ? ` (${when})` : ""}`,
        url,
        content: join([`Note${when ? ` · ${when}` : ""}`, owner ? `Author: ${owner}` : null, relatedTo(related), "", body || "Empty note."]),
      };
    }
    case "emails": {
      const subject = p.hs_email_subject?.trim() || (about ? `Email with ${about}` : "Email");
      const from = [p.hs_email_from_firstname, p.hs_email_from_lastname].filter(Boolean).join(" ");
      const fromLine = p.hs_email_from_email ? `${from ? `${from} <${p.hs_email_from_email}>` : p.hs_email_from_email}` : from;
      const body = plain(p.hs_email_text) || plain(p.hs_email_html);
      return {
        title: `Email: ${subject}${when ? ` (${when})` : ""}`,
        url,
        content: join([
          `Email: ${subject}`,
          when ? `Date: ${when}` : null,
          p.hs_email_direction ? `Direction: ${titleCase(p.hs_email_direction)}` : null,
          fromLine ? `From: ${fromLine}` : null,
          p.hs_email_to_email ? `To: ${p.hs_email_to_email.split(";").map(s => s.trim()).filter(Boolean).join(", ")}` : null,
          owner ? `Logged by: ${owner}` : null,
          relatedTo(related),
          "",
          body || "No email body (Noviant may not have the sales-email-read permission).",
        ]),
      };
    }
    case "calls": {
      const body = plain(p.hs_call_body);
      const title = p.hs_call_title?.trim() || (about ? `Call with ${about}` : body ? firstWords(body) : "Call");
      return {
        title: `Call: ${title}${when ? ` (${when})` : ""}`,
        url,
        content: join([
          `Call: ${title}`,
          when ? `Date: ${when}` : null,
          p.hs_call_direction ? `Direction: ${titleCase(p.hs_call_direction)}` : null,
          p.hs_call_status ? `Status: ${titleCase(p.hs_call_status)}` : null,
          duration(p.hs_call_duration) ? `Duration: ${duration(p.hs_call_duration)}` : null,
          owner ? `Logged by: ${owner}` : null,
          relatedTo(related),
          "",
          body || "No call notes.",
        ]),
      };
    }
    case "meetings": {
      const title = p.hs_meeting_title?.trim() || (about ? `Meeting with ${about}` : "Meeting");
      const start = p.hs_meeting_start_time ?? p.hs_timestamp;
      const startDate = toDate(start);
      const endDate = toDate(p.hs_meeting_end_time);
      const time = startDate
        ? `${startDate.toISOString().slice(0, 16).replace("T", " ")} UTC${endDate ? ` to ${endDate.toISOString().slice(11, 16)} UTC` : ""}`
        : null;
      return {
        title: `Meeting: ${title}${day(start) ? ` (${day(start)})` : ""}`,
        url,
        content: join([
          `Meeting: ${title}`,
          time ? `When: ${time}` : null,
          p.hs_meeting_location ? `Location: ${p.hs_meeting_location}` : null,
          p.hs_meeting_outcome ? `Outcome: ${titleCase(p.hs_meeting_outcome)}` : null,
          owner ? `Organizer: ${owner}` : null,
          relatedTo(related),
          "",
          plain(p.hs_meeting_body) || "No description.",
          p.hs_internal_meeting_notes?.trim() ? `\nInternal notes:\n${plain(p.hs_internal_meeting_notes)}` : null,
        ]),
      };
    }
  }
}

// ── Access ───────────────────────────────────────────────────────────────────

function ownerPrincipals(o: HubSpotOwner | undefined): AccessPrincipal[] {
  if (!o) return [];
  const out: AccessPrincipal[] = [];
  if (o.email) out.push({ type: "email", id: o.email.toLowerCase() });
  if (o.userId) out.push({ type: "external_user", provider: HUBSPOT, id: String(o.userId) });
  return out;
}

/** Owners per team id, built from the owners list (each owner lists its teams). */
export function teamMembers(owners: Iterable<HubSpotOwner>): Map<string, HubSpotOwner[]> {
  const out = new Map<string, HubSpotOwner[]>();
  for (const o of owners) {
    if (o.archived) continue;
    for (const t of o.teams ?? []) {
      const list = out.get(String(t.id)) ?? [];
      list.push(o);
      out.set(String(t.id), list);
    }
  }
  return out;
}

/**
 * Access for a record owned by `ownerId` (hubspot_owner_id) on team `teamId` (hubspot_team_id):
 * restricted to the owner plus members of the owner's teams and of the record's team; `source` when
 * the record has neither (or the source is set to accessMode "source").
 */
export function hubspotAccess(
  ownerId: string | null | undefined,
  teamId: string | null | undefined,
  owners: Map<string, HubSpotOwner>,
  members: Map<string, HubSpotOwner[]>,
  accessMode: "owner_team" | "source" = "owner_team"
): DocumentAccessInput {
  if (accessMode === "source" || (!ownerId && !teamId)) return { mode: "source" };
  const owner = ownerId ? owners.get(ownerId) : undefined;
  const teamIds = new Set<string>([...(owner?.teams ?? []).map(t => String(t.id)), ...(teamId ? [teamId] : [])]);
  const seen = new Map<string, AccessPrincipal>();
  const add = (ps: AccessPrincipal[]) => ps.forEach(p => seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p));
  add(ownerPrincipals(owner));
  for (const t of teamIds) for (const m of members.get(t) ?? []) add(ownerPrincipals(m));
  // An owner we cannot resolve keeps the record restricted (only the source owner sees it): never wider.
  return { mode: "restricted", principals: [...seen.values()] };
}

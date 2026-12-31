/**
 * Salesforce records → readable Noviant documents, and Salesforce sharing → document access (CON-19).
 *
 * Pure functions (no I/O); salesforce.ts queries and writes.
 *
 * Access (an honest approximation, see learning/41-crm.md). Salesforce sharing combines org-wide
 * defaults (OWD), the role hierarchy, sharing rules, teams, territories and manual shares; the REST API
 * exposes the OWD per object (EntityDefinition.InternalSharingModel) but evaluating the rest per user
 * is not practical. We mirror:
 *   - OWD Public Read Only / Read/Write (/Transfer, Full Access) → `source`: anyone who can see the
 *     Salesforce source in Noviant.
 *   - OWD Private (or unknown) → `restricted` to the record owner (email + `external_user` provider
 *     "salesforce", id "<orgId>:<userId>"). Records owned by a queue have no user principal, so only the
 *     person who connected Salesforce sees them in Noviant.
 *   - Contacts "controlled by parent" follow their account (owner of the contact and of the account).
 *   - Tasks/Events: private events → owner only; otherwise they follow the parent record (What/Who/
 *     Account): a public parent → `source`, else the activity owner and the account owner.
 *   - Notes: private notes → owner; otherwise the parent's OWD (owner only when private).
 *   - ContentNotes: the OWD of every linked record (all public → `source`, else the owner and any
 *     users the note is shared with directly).
 *   - Knowledge articles (published) → `source`.
 * Managers above the owner in the role hierarchy and users given access by sharing rules see less in
 * Noviant than in Salesforce, never more.
 */
import { htmlToText } from "@/lib/email";
import type { AccessPrincipal, DocumentAccessInput } from "@/modules/sources/pipeline";
import { salesforceUserKey, SALESFORCE_PROVIDER } from "./salesforce-client";

export type SalesforceObject = "Account" | "Contact" | "Opportunity" | "Case" | "Lead" | "Task" | "Event" | "Note" | "ContentNote" | "Knowledge__kav";

export const SALESFORCE_OBJECTS: SalesforceObject[] = [
  "Account",
  "Contact",
  "Opportunity",
  "Case",
  "Lead",
  "Task",
  "Event",
  "Note",
  "ContentNote",
  "Knowledge__kav",
];

/** Objects whose sharing model decides access (OWD). */
export const SHARING_OBJECTS = ["Account", "Contact", "Opportunity", "Case", "Lead", "Task", "Event", "Campaign", "Contract", "Order"];

const OWNER = ["OwnerId", "Owner.Name", "Owner.Email"];
const ACCOUNT = ["AccountId", "Account.Name", "Account.OwnerId", "Account.Owner.Email"];

/** Fields we would like per object; salesforce.ts keeps only the ones the org's describe returns. */
export const OBJECT_FIELDS: Record<SalesforceObject, string[]> = {
  Account: [
    "Id", "Name", "Type", "Industry", "Website", "Phone", "BillingCity", "BillingState", "BillingCountry", "AnnualRevenue",
    "NumberOfEmployees", "Rating", "Description", "LastActivityDate", "CreatedDate", ...OWNER,
  ],
  Contact: [
    "Id", "Name", "Title", "Email", "Phone", "MobilePhone", "Department", "LeadSource", "MailingCity", "MailingCountry",
    "Description", "LastActivityDate", "CreatedDate", ...ACCOUNT, ...OWNER,
  ],
  Opportunity: [
    "Id", "Name", "StageName", "Amount", "CurrencyIsoCode", "CloseDate", "Probability", "ForecastCategoryName", "Type", "NextStep",
    "LeadSource", "IsClosed", "IsWon", "Description", "LastActivityDate", "CreatedDate", "AccountId", "Account.Name", ...OWNER,
  ],
  Case: [
    "Id", "CaseNumber", "Subject", "Status", "Priority", "Origin", "Type", "Reason", "Description", "IsClosed", "ClosedDate",
    "CreatedDate", "AccountId", "Account.Name", "ContactId", "Contact.Name", ...OWNER,
  ],
  Lead: [
    "Id", "Name", "Company", "Title", "Email", "Phone", "Status", "LeadSource", "Industry", "Rating", "City", "Country",
    "IsConverted", "Description", "CreatedDate", ...OWNER,
  ],
  Task: [
    "Id", "Subject", "Status", "Priority", "ActivityDate", "Description", "Type", "TaskSubtype", "CallType", "CallDurationInSeconds",
    "CallDisposition", "IsClosed", "CreatedDate", "WhoId", "Who.Name", "Who.Type", "WhatId", "What.Name", "What.Type", ...ACCOUNT, ...OWNER,
  ],
  Event: [
    "Id", "Subject", "StartDateTime", "EndDateTime", "IsAllDayEvent", "ActivityDate", "Location", "Description", "Type", "IsPrivate",
    "CreatedDate", "WhoId", "Who.Name", "Who.Type", "WhatId", "What.Name", "What.Type", ...ACCOUNT, ...OWNER,
  ],
  Note: ["Id", "Title", "Body", "IsPrivate", "CreatedDate", "ParentId", "Parent.Name", "Parent.Type", ...OWNER],
  ContentNote: ["Id", "Title", "TextPreview", "CreatedDate", "LastModifiedDate", ...OWNER],
  Knowledge__kav: ["Id", "KnowledgeArticleId", "Title", "Summary", "UrlName", "ArticleNumber", "LastPublishedDate", "Language"],
};

export const FILE_TYPE: Record<SalesforceObject, string> = {
  Account: "salesforce_account",
  Contact: "salesforce_contact",
  Opportunity: "salesforce_opportunity",
  Case: "salesforce_case",
  Lead: "salesforce_lead",
  Task: "salesforce_task",
  Event: "salesforce_event",
  Note: "salesforce_note",
  ContentNote: "salesforce_note",
  Knowledge__kav: "salesforce_knowledge",
};

/** Document external id. Knowledge uses the article id (stable across versions). */
export const salesforceExternalId = (object: SalesforceObject, id: string) => `salesforce-${object.toLowerCase()}-${id}`;

// ── Types ────────────────────────────────────────────────────────────────────

export type SfValue = string | number | boolean | null | undefined | SfRecord;
export interface SfRecord {
  [field: string]: SfValue;
}

export interface Rendered {
  title: string;
  content: string;
  url: string;
}

export interface ContentLink {
  linkedEntityId: string;
  type: string | null;
  name: string | null;
}

// ── Field access ─────────────────────────────────────────────────────────────

/** "Account.Owner.Email" → value. */
export function field(r: SfRecord, path: string): string | null {
  let cur: SfValue = r;
  for (const part of path.split(".")) {
    if (!cur || typeof cur !== "object") return null;
    cur = (cur as SfRecord)[part];
  }
  if (cur === null || cur === undefined || typeof cur === "object") return null;
  return String(cur);
}

/** Salesforce datetimes ("2026-01-01T10:00:00.000+0000") and dates as Date. */
export function sfDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const ms = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(ms) ? new Date(ms) : null;
}

const day = (v: string | null | undefined) => (v ? (sfDate(v)?.toISOString().slice(0, 10) ?? v.slice(0, 10)) : "");

function money(amount: string | null, currency: string | null): string | null {
  if (amount === null || amount === "") return null;
  const n = Number(amount);
  const text = Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : amount;
  return currency ? `${text} ${currency}` : text;
}

const MAX_BODY_CHARS = 50_000;

export function plain(text: string | null | undefined, max = MAX_BODY_CHARS): string {
  if (!text) return "";
  const out = /<[a-z][\s\S]*>/i.test(text) ? htmlToText(text) : text.trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

const join = (lines: Array<string | null | undefined | false>) => lines.filter((l): l is string => typeof l === "string").join("\n");
const line = (label: string, value: string | null | undefined) => (value ? `${label}: ${value}` : null);

function owner(r: SfRecord): string | null {
  const name = field(r, "Owner.Name");
  const email = field(r, "Owner.Email");
  if (name && email) return `${name} (${email})`;
  return name || email || null;
}

export function recordUrl(instanceUrl: string, object: SalesforceObject, id: string): string {
  return `${instanceUrl}/lightning/r/${object}/${encodeURIComponent(id)}/view`;
}

function description(r: SfRecord, fieldName = "Description"): string | null {
  const d = plain(field(r, fieldName));
  return d ? `\nDescription:\n${d}` : null;
}

// ── Records ──────────────────────────────────────────────────────────────────

export function renderSalesforceRecord(object: SalesforceObject, r: SfRecord, instanceUrl: string, extra: { body?: string; links?: ContentLink[] } = {}): Rendered {
  const id = field(r, "Id") ?? "";
  const url = recordUrl(instanceUrl, object, id);
  switch (object) {
    case "Account": {
      const name = field(r, "Name") || `Account ${id}`;
      const location = [field(r, "BillingCity"), field(r, "BillingState"), field(r, "BillingCountry")].filter(Boolean).join(", ");
      return {
        title: `Account: ${name}`,
        url,
        content: join([
          `Account: ${name}`,
          line("Type", field(r, "Type")),
          line("Industry", field(r, "Industry")),
          line("Rating", field(r, "Rating")),
          line("Website", field(r, "Website")),
          line("Phone", field(r, "Phone")),
          line("Location", location),
          line("Employees", field(r, "NumberOfEmployees")),
          line("Annual revenue", money(field(r, "AnnualRevenue"), null)),
          `Owner: ${owner(r) ?? "Unknown"}`,
          line("Last activity", day(field(r, "LastActivityDate"))),
          description(r),
        ]),
      };
    }
    case "Contact": {
      const name = field(r, "Name") || `Contact ${id}`;
      const location = [field(r, "MailingCity"), field(r, "MailingCountry")].filter(Boolean).join(", ");
      return {
        title: `Contact: ${name}${field(r, "Account.Name") ? ` (${field(r, "Account.Name")})` : ""}`,
        url,
        content: join([
          `Contact: ${name}`,
          line("Title", field(r, "Title")),
          line("Department", field(r, "Department")),
          line("Account", field(r, "Account.Name")),
          line("Email", field(r, "Email")),
          line("Phone", field(r, "Phone")),
          line("Mobile", field(r, "MobilePhone")),
          line("Lead source", field(r, "LeadSource")),
          line("Location", location),
          `Owner: ${owner(r) ?? "Unknown"}`,
          line("Last activity", day(field(r, "LastActivityDate"))),
          description(r),
        ]),
      };
    }
    case "Opportunity": {
      const name = field(r, "Name") || `Opportunity ${id}`;
      const prob = field(r, "Probability");
      const status = field(r, "IsWon") === "true" ? "Closed won" : field(r, "IsClosed") === "true" ? "Closed lost" : null;
      return {
        title: `Opportunity: ${name}`,
        url,
        content: join([
          `Opportunity: ${name}`,
          line("Account", field(r, "Account.Name")),
          `Stage: ${field(r, "StageName") ?? "Unknown"}${prob ? ` (${Number(prob)}% probability)` : ""}${status ? ` · ${status}` : ""}`,
          `Amount: ${money(field(r, "Amount"), field(r, "CurrencyIsoCode")) ?? "Not set"}`,
          `Close date: ${day(field(r, "CloseDate")) || "Not set"}`,
          line("Forecast category", field(r, "ForecastCategoryName")),
          `Owner: ${owner(r) ?? "Unknown"}`,
          line("Next step", field(r, "NextStep")),
          line("Last activity", day(field(r, "LastActivityDate"))),
          line("Type", field(r, "Type")),
          line("Lead source", field(r, "LeadSource")),
          line("Created", day(field(r, "CreatedDate"))),
          description(r),
        ]),
      };
    }
    case "Case": {
      const number = field(r, "CaseNumber") ?? id;
      const subject = field(r, "Subject") || "No subject";
      return {
        title: `Case ${number}: ${subject}`,
        url,
        content: join([
          `Case ${number}: ${subject}`,
          `Status: ${field(r, "Status") ?? "Unknown"}${field(r, "IsClosed") === "true" ? " (closed)" : ""}`,
          line("Priority", field(r, "Priority")),
          line("Type", field(r, "Type")),
          line("Reason", field(r, "Reason")),
          line("Origin", field(r, "Origin")),
          line("Account", field(r, "Account.Name")),
          line("Contact", field(r, "Contact.Name")),
          `Owner: ${owner(r) ?? "Unknown"}`,
          line("Opened", day(field(r, "CreatedDate"))),
          line("Closed", day(field(r, "ClosedDate"))),
          description(r),
        ]),
      };
    }
    case "Lead": {
      const name = field(r, "Name") || `Lead ${id}`;
      const location = [field(r, "City"), field(r, "Country")].filter(Boolean).join(", ");
      return {
        title: `Lead: ${name}${field(r, "Company") ? ` (${field(r, "Company")})` : ""}`,
        url,
        content: join([
          `Lead: ${name}`,
          line("Company", field(r, "Company")),
          line("Title", field(r, "Title")),
          `Status: ${field(r, "Status") ?? "Unknown"}${field(r, "IsConverted") === "true" ? " (converted)" : ""}`,
          line("Email", field(r, "Email")),
          line("Phone", field(r, "Phone")),
          line("Industry", field(r, "Industry")),
          line("Rating", field(r, "Rating")),
          line("Lead source", field(r, "LeadSource")),
          line("Location", location),
          `Owner: ${owner(r) ?? "Unknown"}`,
          line("Created", day(field(r, "CreatedDate"))),
          description(r),
        ]),
      };
    }
    case "Task":
    case "Event": {
      const isCall = object === "Task" && (field(r, "TaskSubtype") === "Call" || Boolean(field(r, "CallType")));
      const kind = object === "Event" ? "Event" : isCall ? "Call" : field(r, "TaskSubtype") === "Email" ? "Email" : "Task";
      const subject = field(r, "Subject") || kind;
      const times = [field(r, "StartDateTime"), field(r, "EndDateTime")].map(v => sfDate(v)?.toISOString().slice(0, 16).replace("T", " ")).filter(Boolean);
      const when =
        object === "Event"
          ? field(r, "IsAllDayEvent") === "true"
            ? day(field(r, "ActivityDate") ?? field(r, "StartDateTime"))
            : times.length
              ? `${times.join(" to ")} UTC`
              : ""
          : day(field(r, "ActivityDate"));
      const related = [
        field(r, "What.Name") ? `${field(r, "What.Type") ?? "Record"}: ${field(r, "What.Name")}` : null,
        field(r, "Who.Name") ? `${field(r, "Who.Type") ?? "Person"}: ${field(r, "Who.Name")}` : null,
        field(r, "Account.Name") && field(r, "Account.Name") !== field(r, "What.Name") ? `Account: ${field(r, "Account.Name")}` : null,
      ].filter(Boolean);
      const duration = Number(field(r, "CallDurationInSeconds"));
      return {
        title: `${kind}: ${subject}${when ? ` (${when.slice(0, 10)})` : ""}`,
        url,
        content: join([
          `${kind}: ${subject}`,
          object === "Event" ? line("When", when) : line("Due", when),
          object === "Task" ? line("Status", field(r, "Status")) : null,
          object === "Task" ? line("Priority", field(r, "Priority")) : null,
          line("Location", field(r, "Location")),
          isCall ? line("Call type", field(r, "CallType")) : null,
          isCall && Number.isFinite(duration) && duration > 0 ? `Duration: ${Math.floor(duration / 60)} min ${duration % 60} s` : null,
          isCall ? line("Call result", field(r, "CallDisposition")) : null,
          `Assigned to: ${owner(r) ?? "Unknown"}`,
          related.length ? `Related to: ${related.join("; ")}` : null,
          "",
          plain(field(r, "Description")) || "No description.",
        ]),
      };
    }
    case "Note": {
      const title = field(r, "Title") || "Note";
      const parent = field(r, "Parent.Name") ? `${field(r, "Parent.Type") ?? "Record"}: ${field(r, "Parent.Name")}` : null;
      return {
        title: `Note: ${title}${field(r, "Parent.Name") ? ` (${field(r, "Parent.Name")})` : ""}`,
        url,
        content: join([`Note: ${title}`, line("Related to", parent), line("Author", owner(r)), line("Created", day(field(r, "CreatedDate"))), "", plain(field(r, "Body")) || "Empty note."]),
      };
    }
    case "ContentNote": {
      const title = field(r, "Title") || "Note";
      const links = (extra.links ?? []).filter(l => l.type !== "User" && l.name);
      return {
        title: `Note: ${title}${links[0]?.name ? ` (${links[0].name})` : ""}`,
        url,
        content: join([
          `Note: ${title}`,
          links.length ? `Related to: ${links.slice(0, 20).map(l => `${l.type ?? "Record"}: ${l.name}`).join("; ")}` : null,
          line("Author", owner(r)),
          line("Created", day(field(r, "CreatedDate"))),
          "",
          plain(extra.body) || plain(field(r, "TextPreview")) || "Empty note.",
        ]),
      };
    }
    case "Knowledge__kav": {
      const title = field(r, "Title") || "Article";
      return {
        title: `Knowledge: ${title}`,
        url: recordUrl(instanceUrl, "Knowledge__kav", id),
        content: join([
          `Knowledge article: ${title}`,
          line("Article number", field(r, "ArticleNumber")),
          line("Published", day(field(r, "LastPublishedDate"))),
          line("Language", field(r, "Language")),
          field(r, "Summary") ? `\nSummary:\n${plain(field(r, "Summary"))}` : null,
          extra.body ? `\n${plain(extra.body)}` : null,
        ]),
      };
    }
  }
}

// ── Access ───────────────────────────────────────────────────────────────────

/** EntityDefinition.InternalSharingModel per object, e.g. { Account: "Private", Lead: "ReadWrite" }. */
export type SharingModels = Record<string, string | null | undefined>;

const PUBLIC_MODELS = new Set(["read", "readwrite", "readwritetransfer", "fullaccess", "readselect", "edit", "all"]);

/** The OWD that decides who sees records of `object`, following "controlled by parent" for contacts. */
export function effectiveModel(object: string, models: SharingModels): string {
  const model = models[object] ?? "Private";
  if (/^controlledbyparent$/i.test(model)) {
    if (object === "Contact") return effectiveModel("Account", models);
    return "ControlledByParent";
  }
  return model;
}

export function isPublicModel(model: string | null | undefined): boolean {
  return Boolean(model && PUBLIC_MODELS.has(model.toLowerCase()));
}

const isUserId = (id: string | null | undefined): id is string => Boolean(id && /^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id));

function userPrincipals(orgId: string, userId: string | null, email: string | null): AccessPrincipal[] {
  const out: AccessPrincipal[] = [];
  if (isUserId(userId)) out.push({ type: "external_user", provider: SALESFORCE_PROVIDER, id: salesforceUserKey(orgId, userId) });
  if (isUserId(userId) && email) out.push({ type: "email", id: email.toLowerCase() });
  return out;
}

function restricted(principals: AccessPrincipal[]): DocumentAccessInput {
  const seen = new Map<string, AccessPrincipal>();
  for (const p of principals) seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p);
  return { mode: "restricted", principals: [...seen.values()] };
}

/** Parent object type of an activity: What.Type, then Who.Type, then Account. */
function activityParent(r: SfRecord): string | null {
  return field(r, "What.Type") ?? field(r, "Who.Type") ?? (field(r, "AccountId") ? "Account" : null);
}

/** Who may see this record in Noviant, per the mapping documented at the top of this file. */
export function salesforceAccess(object: SalesforceObject, r: SfRecord, orgId: string, models: SharingModels, links: ContentLink[] = []): DocumentAccessInput {
  const ownerP = userPrincipals(orgId, field(r, "OwnerId"), field(r, "Owner.Email"));
  const accountOwnerP = userPrincipals(orgId, field(r, "Account.OwnerId"), field(r, "Account.Owner.Email"));

  switch (object) {
    case "Knowledge__kav":
      return { mode: "source" };
    case "Account":
    case "Opportunity":
    case "Case":
    case "Lead":
      return isPublicModel(effectiveModel(object, models)) ? { mode: "source" } : restricted(ownerP);
    case "Contact":
      if (isPublicModel(effectiveModel("Contact", models))) return { mode: "source" };
      return restricted(/^controlledbyparent$/i.test(models.Contact ?? "") ? [...ownerP, ...accountOwnerP] : ownerP);
    case "Task":
    case "Event": {
      if (field(r, "IsPrivate") === "true") return restricted(ownerP);
      const own = models[object];
      if (own && !/^controlledbyparent$/i.test(own)) return isPublicModel(own) ? { mode: "source" } : restricted(ownerP);
      const parent = activityParent(r);
      if (parent && isPublicModel(effectiveModel(parent, models))) return { mode: "source" };
      return restricted([...ownerP, ...accountOwnerP]);
    }
    case "Note": {
      if (field(r, "IsPrivate") === "true") return restricted(ownerP);
      const parent = field(r, "Parent.Type");
      return parent && isPublicModel(effectiveModel(parent, models)) ? { mode: "source" } : restricted(ownerP);
    }
    case "ContentNote": {
      const records = links.filter(l => l.type !== "User");
      const users = links.filter(l => l.type === "User").flatMap(l => userPrincipals(orgId, l.linkedEntityId, null));
      if (records.length > 0 && records.every(l => l.type && isPublicModel(effectiveModel(l.type, models)))) return { mode: "source" };
      return restricted([...ownerP, ...users]);
    }
  }
}

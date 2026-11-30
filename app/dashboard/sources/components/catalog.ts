/**
 * The connector catalog shown in "Add a source".
 * Only connectors with a real OAuth flow and sync job (modules/sources/connectors/*)
 * are connectable. Planned tools are listed separately and cannot be clicked.
 */

import { CONNECTORS as ATLASSIAN } from "./catalog/atlassian";
import { CONNECTORS as CRM } from "./catalog/crm";
import { CONNECTORS as MICROSOFT } from "./catalog/microsoft";
import { CONNECTORS as SUPPORT_MESSAGING } from "./catalog/support-messaging";
import { CONNECTORS as WORK_FILES } from "./catalog/work-files";

export type CatalogCategory =
  | "docs" | "communication" | "email" | "calendar" | "engineering" | "files" | "crm" | "suite" | "support" | "projects";

export const CATEGORY_LABEL: Record<CatalogCategory, string> = {
  docs: "Docs & wikis",
  communication: "Communication",
  email: "Email",
  calendar: "Calendar",
  engineering: "Engineering",
  files: "Files",
  crm: "CRM & sales",
  suite: "Productivity suite",
  support: "Customer support",
  projects: "Project management",
};

/** Order of the sections for available connectors. */
export const AVAILABLE_CATEGORIES: CatalogCategory[] = ["docs", "communication", "email", "calendar", "engineering", "projects", "crm", "support", "files"];

export interface Connector {
  /** Source type stored on the row, e.g. "google_drive". */
  type: string;
  name: string;
  category: CatalogCategory;
  /** What the connector reads, based on its sync code. */
  description: string;
  /** OAuth start route. The route reads the workspace and user from the session. */
  connectPath: string;
  /**
   * True when connecting again updates the existing source (Slack, Linear).
   * The other callbacks create a new source each time.
   */
  reconnectUpdatesInPlace: boolean;
  /** Provider-specific scope picker in the source settings. */
  scope?: "folders" | "repos";
}

const CORE_CONNECTORS: Connector[] = [
  {
    type: "notion",
    name: "Notion",
    category: "docs",
    description: "Pages and databases you share with Corely",
    connectPath: "/api/sources/notion/connect",
    reconnectUpdatesInPlace: false,
  },
  {
    type: "slack",
    name: "Slack",
    category: "communication",
    description: "Messages in public channels the Corely app is in",
    connectPath: "/api/sources/slack/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "gmail",
    name: "Gmail",
    category: "email",
    description: "Email threads and their attachments from the last 180 days, visible only to you",
    connectPath: "/api/sources/gmail/connect",
    reconnectUpdatesInPlace: false,
  },
  {
    type: "google_calendar",
    name: "Google Calendar",
    category: "calendar",
    description: "Events from 90 days back to 180 days ahead, visible to their attendees",
    connectPath: "/api/sources/google-calendar/connect",
    reconnectUpdatesInPlace: false,
  },
  {
    type: "github",
    name: "GitHub",
    category: "engineering",
    description: "READMEs, issues and pull requests from your repositories",
    connectPath: "/api/sources/github/connect",
    reconnectUpdatesInPlace: false,
    scope: "repos",
  },
  {
    type: "linear",
    name: "Linear",
    category: "engineering",
    description: "Issues and their comments",
    connectPath: "/api/sources/linear/connect",
    reconnectUpdatesInPlace: true,
  },
  {
    type: "google_drive",
    name: "Google Drive",
    category: "files",
    description: "Docs, Sheets, Slides, PDFs and Office files, including Shared Drives, from all of Drive or chosen folders",
    connectPath: "/api/sources/google-drive/connect",
    reconnectUpdatesInPlace: false,
    scope: "folders",
  },
];

/** Every connectable tool: the core set plus the per-area lists in ./catalog/. */
export const CONNECTORS: Connector[] = [...CORE_CONNECTORS, ...ATLASSIAN, ...CRM, ...MICROSOFT, ...SUPPORT_MESSAGING, ...WORK_FILES];

export function connectorFor(type: string | null | undefined) {
  return CONNECTORS.find((c) => c.type === type);
}

/** Tools on the roadmap. Shown read-only: there is no connector for them yet. */
const ROADMAP: { type: string; name: string; category: CatalogCategory; detail?: string; covers?: string[] }[] = [
  { type: "jira", name: "Jira", category: "engineering" },
  { type: "confluence", name: "Confluence", category: "docs" },
  { type: "hubspot", name: "HubSpot", category: "crm" },
  { type: "salesforce", name: "Salesforce", category: "crm" },
  {
    type: "microsoft_365", name: "Microsoft 365", category: "suite", detail: "Outlook, Teams, SharePoint and OneDrive",
    covers: ["microsoft_outlook", "microsoft_onedrive", "microsoft_teams", "microsoft_calendar"],
  },
  { type: "whatsapp", name: "WhatsApp Business", category: "communication" },
  { type: "zendesk", name: "Zendesk", category: "support" },
  { type: "intercom", name: "Intercom", category: "support" },
  { type: "asana", name: "Asana", category: "projects" },
  { type: "dropbox", name: "Dropbox", category: "files" },
  { type: "box", name: "Box", category: "files" },
];

/** Tools on the roadmap that have no working connector yet (drops out automatically once one lands). */
export const PLANNED = ROADMAP.filter(
  (p) => !CONNECTORS.some((c) => c.type === p.type || (p.covers ?? []).includes(c.type))
).map(({ covers: _covers, ...rest }) => rest);

/** Accepts the provider names the callbacks send ("google_drive") and loose forms ("google-drive"). */
export function providerKey(raw: string | null | undefined) {
  const t = (raw || "").toLowerCase().replace(/[\s-]+/g, "_");
  if (t === "drive" || t === "google_drive" || t === "googledrive") return "google_drive";
  if (t === "calendar" || t === "google_calendar" || t === "googlecalendar") return "google_calendar";
  return t;
}

export function providerName(raw: string | null | undefined) {
  const key = providerKey(raw);
  return connectorFor(key)?.name ?? "the tool";
}

/**
 * Readable messages for the `error` codes the OAuth callbacks redirect with
 * (/dashboard/sources?error=<code>&provider=<provider>).
 */
export function oauthErrorMessage(code: string, provider: string | null): { title: string; description: string } {
  const name = providerName(provider);
  switch (code) {
    case "access_denied":
      return {
        title: `${name} wasn't connected`,
        description: `Access was not granted in ${name}, so nothing was connected. Try again and choose Allow.`,
      };
    case "invalid_state":
      return {
        title: `Couldn't verify the ${name} connection`,
        description: "The connection request expired or was changed on the way back. Start it again from this page.",
      };
    case "missing_params":
      return {
        title: `${name} didn't finish connecting`,
        description: `${name} sent back an incomplete response. Try connecting again.`,
      };
    case "not_configured":
      return {
        title: `${name} isn't set up on this server`,
        description: `Corely has no OAuth app credentials for ${name}. Ask your administrator to add them, then try again.`,
      };
    case "token_exchange_failed":
      return {
        title: `${name} sign-in failed`,
        description: `${name} didn't accept the sign-in code. Try connecting again.`,
      };
    case "no_refresh_token":
      return {
        title: `${name} didn't grant offline access`,
        description:
          "Remove Corely from your Google account's third-party access (myaccount.google.com/permissions), then connect again.",
      };
    case "plan_limit":
      return {
        title: `${name} wasn't connected`,
        description: "Your plan's source limit is reached. Remove a source or upgrade the plan in Settings, then connect again.",
      };
    case "scope_denied":
      return {
        title: `${name} needs read access`,
        description: `Some permissions were unticked on Google's consent screen, so Corely can't read ${name}. Connect again and leave every box ticked.`,
      };
    case "forbidden":
      return {
        title: `You can't connect ${name}`,
        description: "Connecting sources needs the sources permission in this workspace. Ask an admin.",
      };
    case "user_not_found":
      return {
        title: "Couldn't match your Corely account",
        description: "Your session doesn't match this workspace. Sign in again, then reconnect.",
      };
    default:
      return {
        title: `Couldn't connect ${name}`,
        description: "Something went wrong while connecting. Try again in a moment.",
      };
  }
}

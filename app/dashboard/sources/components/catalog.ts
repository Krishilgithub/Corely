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
  /**
   * Provider-specific scope picker in the source settings: Drive folders, GitHub repositories,
   * SharePoint sites (OneDrive & SharePoint) or extra Google calendars.
   */
  scope?: ScopeKind;
  /**
   * The first sync waits a few minutes after connect so the scope can be chosen first (Drive and
   * GitHub). The Sources page opens the scope picker right after connecting these.
   */
  scopeBeforeFirstSync?: boolean;
  /** Other ways to connect, shown under the main button (e.g. a Salesforce sandbox). */
  alternateConnects?: { label: string; href: string; description?: string }[];
}

export type ScopeKind = "folders" | "repos" | "sites" | "calendars";

const CORE_CONNECTORS: Connector[] = [
  {
    type: "notion",
    name: "Notion",
    category: "docs",
    description: "Pages and databases you share with Noviant",
    connectPath: "/api/sources/notion/connect",
    reconnectUpdatesInPlace: false,
  },
  {
    type: "slack",
    name: "Slack",
    category: "communication",
    description: "Messages and files in the channels the Noviant app is added to",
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
    scope: "calendars",
  },
  {
    type: "github",
    name: "GitHub",
    category: "engineering",
    description: "READMEs, issues and pull requests from your repositories",
    connectPath: "/api/sources/github/connect",
    reconnectUpdatesInPlace: false,
    scope: "repos",
    scopeBeforeFirstSync: true,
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
    scopeBeforeFirstSync: true,
  },
];

/** Every connectable tool: the core set plus the per-area lists in ./catalog/. */
export const CONNECTORS: Connector[] = [...CORE_CONNECTORS, ...ATLASSIAN, ...CRM, ...MICROSOFT, ...SUPPORT_MESSAGING, ...WORK_FILES];

export function connectorFor(type: string | null | undefined) {
  return CONNECTORS.find((c) => c.type === type);
}

/**
 * Every source type that can be connected. Each one has a sync connector (lib/jobs/connectors.ts;
 * catalog.test.ts keeps the two lists equal) and its OAuth callback queues the first sync.
 */
export const CONNECTOR_TYPES: readonly string[] = CONNECTORS.map((c) => c.type);

/**
 * Accounts that several products share. Identities (Profile → Connected accounts) and OAuth errors
 * raised before the product is known use these names.
 */
const ACCOUNT_NAMES: Record<string, string> = {
  google: "Google",
  microsoft: "Microsoft 365",
  atlassian: "Atlassian",
};

/** A readable name for a source type or account provider, or null when unknown. */
export function providerDisplayName(raw: string | null | undefined): string | null {
  const key = providerKey(raw);
  return connectorFor(key)?.name ?? ACCOUNT_NAMES[key] ?? null;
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
  return providerDisplayName(raw) ?? "the tool";
}

/** The Microsoft product a source type belongs to, for the admin-consent link (microsoft_teams → teams). */
const MICROSOFT_PRODUCT_OF: Record<string, string> = {
  microsoft_outlook: "outlook",
  microsoft_calendar: "calendar",
  microsoft_teams: "teams",
  microsoft_onedrive: "onedrive",
};

/** Where a Microsoft 365 tenant admin approves Noviant for the whole organization. */
export function microsoftAdminConsentPath(provider: string | null | undefined): string {
  return `/api/sources/microsoft/admin-consent?product=${MICROSOFT_PRODUCT_OF[providerKey(provider)] ?? "teams"}`;
}

export interface OAuthErrorMessage {
  title: string;
  description: string;
  /** A next step that is not "try again" (e.g. the admin-consent link). */
  action?: { label: string; href: string };
}

/**
 * Readable messages for the `error` codes the OAuth callbacks redirect with
 * (/dashboard/sources?error=<code>&provider=<provider>).
 */
export function oauthErrorMessage(code: string, provider: string | null): OAuthErrorMessage {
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
        description: `Noviant has no OAuth app credentials for ${name}. Ask your administrator to add them, then try again.`,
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
          "Remove Noviant from your Google account's third-party access (myaccount.google.com/permissions), then connect again.",
      };
    case "plan_limit":
      return {
        title: `${name} wasn't connected`,
        description: "Your plan's source limit is reached. Remove a source or upgrade the plan in Settings, then connect again.",
      };
    case "scope_denied":
      return {
        title: `${name} needs read access`,
        description: `Some permissions were not granted on the consent screen, so Noviant can't read ${name}. Connect again and leave every permission ticked.`,
      };
    case "forbidden":
      return {
        title: `You can't connect ${name}`,
        description: "Connecting sources needs the sources permission in this workspace. Ask an admin.",
      };
    case "policy_off":
      return {
        title: `${name} is turned off`,
        description: `An admin turned ${name} off for this workspace. Open Add a source and choose Ask an admin to request it.`,
      };
    case "policy_admins_only":
      return {
        title: `Only admins can connect ${name}`,
        description: `Your workspace keeps ${name} to admins. Open Add a source and choose Ask an admin to request it.`,
      };
    case "policy_role":
      return {
        title: `Your role can't connect ${name}`,
        description: `An admin chose which roles can connect ${name}. Open Add a source and choose Ask an admin to request it.`,
      };
    case "policy_no_permission":
      return {
        title: `You can't connect ${name}`,
        description: "Connecting sources needs the sources permission in this workspace. Ask an admin.",
      };
    case "admin_consent_required":
      return {
        title: `${name} needs your Microsoft 365 admin's approval`,
        description:
          "Ask your Microsoft 365 admin to approve Noviant for your organization, then connect again. An admin can approve it with the button here, or under the Microsoft product in Add a source.",
        action: { label: "Approve as admin", href: microsoftAdminConsentPath(provider) },
      };
    case "no_site":
      return {
        title: `No ${name} site found`,
        description: `The Atlassian account you signed in with has no ${name} site Noviant can read. Sign in with an account that belongs to your company's site, or ask a site admin to give you access, then connect again.`,
      };
    case "connect_failed":
      return {
        title: `Couldn't connect ${name}`,
        description: "Something went wrong while connecting. Try again in a moment.",
      };
    case "user_not_found":
      return {
        title: "Couldn't match your Noviant account",
        description: "Your session doesn't match this workspace. Sign in again, then reconnect.",
      };
    default:
      return {
        title: `Couldn't connect ${name}`,
        description: "Something went wrong while connecting. Try again in a moment.",
      };
  }
}

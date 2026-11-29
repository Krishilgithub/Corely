/*
 * Facts shared by the public pages. Keep every claim here true to what the
 * product does today; planned work belongs only in ROADMAP, with no dates.
 */

/* The one public contact address used across the site. */
export const CONTACT_EMAIL = "support@corely.ai";

/* Connectors a workspace can connect today, plus file upload. */
export const LIVE_CONNECTORS = ["Notion", "Google Drive", "Gmail", "GitHub", "Slack", "Linear"] as const;

/* Connectors that are planned but not built. Always shown under a "Planned" label. */
export const PLANNED_CONNECTORS = [
  "Jira",
  "Confluence",
  "HubSpot",
  "Salesforce",
  "Microsoft 365",
  "WhatsApp Business",
] as const;

/* Planned capabilities. No dates: nothing here is promised for a specific release. */
export const ROADMAP = [
  "Single sign-on (SSO / SAML) and SCIM user provisioning",
  "Scheduled background sync for every connector",
  "Data residency options",
  "More connectors: " + PLANNED_CONNECTORS.join(", "),
] as const;

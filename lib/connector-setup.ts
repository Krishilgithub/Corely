/**
 * Which connectors this deployment can connect: their OAuth app credentials are set. The checks
 * mirror each connect route's own `not_configured` check, so "Add a source" can say "Not set up on
 * this server" before anyone clicks instead of after a failed sign-in. Server only (reads env).
 */

const env = (name: string) => Boolean(process.env[name]?.trim());
const both = (id: string, secret: string) => env(id) && env(secret);

const google = (product?: "gmail") =>
  product === "gmail"
    ? (env("GMAIL_CLIENT_ID") || env("GOOGLE_CLIENT_ID")) && (env("GMAIL_CLIENT_SECRET") || env("GOOGLE_CLIENT_SECRET"))
    : both("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
const microsoft = () => both("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET");
const atlassian = () => both("ATLASSIAN_CLIENT_ID", "ATLASSIAN_CLIENT_SECRET");

const CHECKS: Record<string, () => boolean> = {
  notion: () => env("NOTION_CLIENT_ID"),
  slack: () => env("SLACK_CLIENT_ID"),
  github: () => env("GITHUB_CLIENT_ID"),
  linear: () => env("LINEAR_CLIENT_ID"),
  gmail: () => google("gmail"),
  google_calendar: () => google(),
  google_drive: () => google(),
  jira: atlassian,
  confluence: atlassian,
  hubspot: () => both("HUBSPOT_CLIENT_ID", "HUBSPOT_CLIENT_SECRET"),
  salesforce: () => both("SALESFORCE_CLIENT_ID", "SALESFORCE_CLIENT_SECRET"),
  microsoft_outlook: microsoft,
  microsoft_calendar: microsoft,
  microsoft_teams: microsoft,
  microsoft_onedrive: microsoft,
  zendesk: () => both("ZENDESK_CLIENT_ID", "ZENDESK_CLIENT_SECRET"),
  intercom: () => both("INTERCOM_CLIENT_ID", "INTERCOM_CLIENT_SECRET"),
  asana: () => both("ASANA_CLIENT_ID", "ASANA_CLIENT_SECRET"),
  dropbox: () => both("DROPBOX_APP_KEY", "DROPBOX_APP_SECRET"),
  box: () => both("BOX_CLIENT_ID", "BOX_CLIENT_SECRET"),
  // A WhatsApp number can always be connected by hand (phone number id + token form).
  whatsapp: () => true,
};

/** True when the connector's sign-in can start on this deployment. Unknown types count as set up. */
export function isConnectorSetUp(type: string): boolean {
  const check = CHECKS[type];
  return check ? check() : true;
}

export function connectorSetupMap(types: readonly string[]): Record<string, boolean> {
  return Object.fromEntries(types.map((t) => [t, isConnectorSetUp(t)]));
}

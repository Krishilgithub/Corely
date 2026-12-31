/**
 * What each connector reads, never reads and asks permission for, in plain words, for the detail
 * pane of "Add a source". Written from each connector's sync code and OAuth scopes
 * (modules/sources/connectors/*). Actions automations can take are listed from the action registry
 * (GET /api/sources/policy), not here. catalog.test.ts checks every connectable tool has an entry.
 */

export interface ConnectorFacts {
  /** What Noviant never reads from the tool. */
  neverReads: string[];
  /** The access the sign-in screen asks for, in plain words. */
  access: string[];
  /** Who sees the content in Noviant by default. */
  defaultAudience: string;
}

const FOLLOWS_TOOL = "Everyone in the workspace, except items the tool shares with specific people only";
const ONLY_YOU = "Only you, unless you share it";

export const CONNECTOR_FACTS: Record<string, ConnectorFacts> = {
  notion: {
    neverReads: ["Pages you don't share with the Noviant integration in Notion"],
    access: ["Read the pages and databases you pick on Notion's sharing screen"],
    defaultAudience: FOLLOWS_TOOL,
  },
  slack: {
    neverReads: ["Channels and conversations the Noviant app hasn't been added to"],
    access: [
      "Read messages and files in channels the Noviant app is added to",
      "See member names and emails, to match who may see what",
    ],
    defaultAudience: "Everyone in the workspace for public channels; members only for private ones",
  },
  gmail: {
    neverReads: ["Mail older than 180 days", "Anyone else's mailbox"],
    access: ["Read-only access to your Gmail"],
    defaultAudience: ONLY_YOU,
  },
  google_calendar: {
    neverReads: ["Calendars you don't choose", "Events more than 90 days back or 180 days ahead"],
    access: ["Read-only access to your calendars"],
    defaultAudience: "The attendees of each event",
  },
  github: {
    neverReads: ["Source code (only READMEs and docs folders)", "Repositories you leave out of the scope"],
    access: ["Read your repositories, organizations and profile (GitHub's repo scope)"],
    defaultAudience: "Everyone in the workspace; private repositories only to people GitHub lets in",
  },
  linear: {
    neverReads: ["Teams your Linear account can't open"],
    access: ["Read issues and comments"],
    defaultAudience: FOLLOWS_TOOL,
  },
  google_drive: {
    neverReads: ["Folders you leave out of the scope", "Images, video and audio files"],
    access: ["Read-only access to Google Drive, including Shared Drives"],
    defaultAudience: "The people each file is shared with in Drive",
  },
  jira: {
    neverReads: ["Projects your Atlassian account can't browse"],
    access: ["Read Jira work items and users"],
    defaultAudience: "Whoever can browse the project in Jira",
  },
  confluence: {
    neverReads: ["Spaces and restricted pages your Atlassian account can't open"],
    access: ["Read spaces, pages, blog posts, comments and attachments"],
    defaultAudience: "Whoever can open the space or page in Confluence",
  },
  hubspot: {
    neverReads: ["Marketing emails, forms and website analytics"],
    access: ["Read CRM records and their activity"],
    defaultAudience: "Owned records to their owner's team; the rest to everyone",
  },
  salesforce: {
    neverReads: ["Reports, dashboards and setup metadata"],
    access: ["Read accounts, contacts, opportunities, cases, leads and Knowledge"],
    defaultAudience: "Private records to their owner; the rest to everyone",
  },
  microsoft_outlook: {
    neverReads: ["Mail older than 180 days", "Anyone else's mailbox"],
    access: ["Read your mail (Mail.Read)"],
    defaultAudience: ONLY_YOU,
  },
  microsoft_calendar: {
    neverReads: ["Events more than 90 days back or 180 days ahead", "Other people's calendars"],
    access: ["Read your calendar"],
    defaultAudience: "The attendees of each event",
  },
  microsoft_teams: {
    neverReads: ["Teams and chats you're not a member of"],
    access: ["Read channel threads and your chats"],
    defaultAudience: "The members of each team, channel or chat",
  },
  microsoft_onedrive: {
    neverReads: ["SharePoint sites you don't follow or choose", "Images, video and audio files"],
    access: ["Read your OneDrive files and the SharePoint sites you follow"],
    defaultAudience: "The people each file is shared with",
  },
  whatsapp: {
    neverReads: ["Chats from before you connect (WhatsApp keeps no history for apps)", "Your personal WhatsApp"],
    access: ["Receive messages sent to your business number"],
    defaultAudience: ONLY_YOU,
  },
  zendesk: {
    neverReads: ["Agent-only internal notes, for people who aren't agents"],
    access: ["Read tickets and Help Center articles"],
    defaultAudience: "Everyone in the workspace; internal notes to agents only",
  },
  intercom: {
    neverReads: ["Teammate-only notes, for people who aren't teammates"],
    access: ["Read conversations, companies and Help Center articles"],
    defaultAudience: "Everyone in the workspace; internal notes to teammates only",
  },
  asana: {
    neverReads: ["Private projects you're not a member of"],
    access: ["Read projects, tasks, comments and status updates"],
    defaultAudience: "Everyone in the workspace; private projects to their members only",
  },
  dropbox: {
    neverReads: ["Images, video and audio files"],
    access: ["Read-only access to your files and sharing (no edits)"],
    defaultAudience: "The people each file is shared with",
  },
  box: {
    neverReads: ["Folders you don't collaborate on", "Images, video and audio files"],
    access: ["Read your Box folders and files"],
    defaultAudience: "The collaborators of each folder",
  },
};

export function factsFor(type: string): ConnectorFacts | undefined {
  return CONNECTOR_FACTS[type];
}

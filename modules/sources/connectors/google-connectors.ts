/**
 * OAuth definitions of the three Google connectors, used by their connect and callback routes.
 * One Google Cloud OAuth app (GOOGLE_CLIENT_ID/SECRET) serves all three; Gmail may use its own
 * (GMAIL_CLIENT_ID/SECRET). Redirect URIs: appUrl(callbackPath) for each.
 */
import { google } from "googleapis";
import type { GoogleConnector } from "./google-oauth";

/** Drive waits this long before its first sync, so the folder picker shown after connecting is used. */
export const DRIVE_FIRST_SYNC_DELAY_MS = 10 * 60_000;

export const GOOGLE_DRIVE_CONNECTOR: GoogleConnector = {
  provider: "google_drive",
  product: "Google Drive",
  callbackPath: "/api/sources/google-drive/callback",
  scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  firstSyncDelayMs: DRIVE_FIRST_SYNC_DELAY_MS,
  describe: async ({ client, email, name }) => {
    let displayName = name;
    try {
      const about = await google.drive({ version: "v3", auth: client }).about.get({ fields: "user(displayName,emailAddress)" });
      displayName = about.data.user?.displayName ?? displayName;
    } catch {
      // Name only; the account email from userinfo is enough.
    }
    return { name: displayName ? `${displayName}'s Drive` : email ? `${email} (Drive)` : "Google Drive", config: {} };
  },
};

export const GMAIL_CONNECTOR: GoogleConnector = {
  provider: "gmail",
  product: "Gmail",
  callbackPath: "/api/sources/gmail/callback",
  scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  describe: async ({ client, email }) => {
    let mailbox = email;
    try {
      const profile = await google.gmail({ version: "v1", auth: client }).users.getProfile({ userId: "me" });
      mailbox = profile.data.emailAddress?.toLowerCase() ?? mailbox;
    } catch {
      // Fall back to the account email.
    }
    return { name: `${mailbox ?? "Gmail"} (Gmail)`, config: mailbox ? { email: mailbox } : {} };
  },
};

export const GOOGLE_CALENDAR_CONNECTOR: GoogleConnector = {
  provider: "google_calendar",
  product: "Google Calendar",
  callbackPath: "/api/sources/google-calendar/callback",
  scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
  describe: async ({ email }) => ({ name: `${email ?? "Google"} (Calendar)`, config: { calendarIds: ["primary"] } }),
};

/**
 * Configuration for Noviant inside Slack and Microsoft Teams (C8).
 *
 * Two layers:
 *  - Deployment (env): the Slack app's signing secret, the Azure Bot's app id/password/tenant.
 *    Without them the endpoints answer 503 and Settings says "Needs setup".
 *  - Workspace (workspace.settings.bots): admins turn each bot on/off, choose how Slack channel
 *    answers are delivered, and connect a Microsoft Entra tenant to the workspace.
 *
 * Pure helpers only (no database): shared by routes, jobs and tests.
 */

export type BotPlatform = "slack" | "teams";

/**
 * How Slack channel answers are delivered:
 *  - "auto":    in the thread for everyone when every source the answer drew on is visible to the
 *               whole workspace (and the channel is not shared with another organisation);
 *               otherwise privately to the asker (ephemeral).
 *  - "private": always privately to the asker.
 */
export type SlackChannelReplies = "auto" | "private";

export interface WorkspaceBotSettings {
  slack: { enabled: boolean; channelReplies: SlackChannelReplies };
  teams: { enabled: boolean; tenantId: string | null };
}

export const DEFAULT_BOT_SETTINGS: WorkspaceBotSettings = {
  slack: { enabled: true, channelReplies: "auto" },
  teams: { enabled: true, tenantId: null },
};

/** Microsoft Entra tenant ids are GUIDs. */
export const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The bot settings stored on a workspace, with defaults for anything missing or invalid. */
export function readBotSettings(workspaceSettings: unknown): WorkspaceBotSettings {
  const bots = obj(obj(workspaceSettings).bots);
  const slack = obj(bots.slack);
  const teams = obj(bots.teams);
  const tenantId = typeof teams.tenantId === "string" && TENANT_ID_RE.test(teams.tenantId.trim()) ? teams.tenantId.trim().toLowerCase() : null;
  return {
    slack: {
      enabled: typeof slack.enabled === "boolean" ? slack.enabled : DEFAULT_BOT_SETTINGS.slack.enabled,
      channelReplies: slack.channelReplies === "private" ? "private" : "auto",
    },
    teams: {
      enabled: typeof teams.enabled === "boolean" ? teams.enabled : DEFAULT_BOT_SETTINGS.teams.enabled,
      tenantId,
    },
  };
}

/** workspace.settings with `bots` replaced by `next` (other keys kept). */
export function withBotSettings(workspaceSettings: unknown, next: WorkspaceBotSettings): Record<string, unknown> {
  return { ...obj(workspaceSettings), bots: next };
}

// ── Slack ────────────────────────────────────────────────────────────────────

/** The slash command the Slack app registers. */
export const SLACK_SLASH_COMMAND = "/noviant";

/**
 * Bot scopes the Slack bot needs on top of the connector's read scopes
 * (modules/sources/connectors/slack-api.ts SLACK_BOT_SCOPES).
 */
export const SLACK_BOT_ANSWER_SCOPES = ["commands", "app_mentions:read", "chat:write", "im:history", "users:read", "users:read.email"] as const;

/** Scopes from SLACK_BOT_ANSWER_SCOPES missing from a granted scope string ("a,b,c"). */
export function missingSlackScopes(granted: unknown): string[] {
  const have = new Set(
    String(typeof granted === "string" ? granted : "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  return SLACK_BOT_ANSWER_SCOPES.filter((s) => !have.has(s));
}

export function slackSigningSecret(): string | null {
  return process.env.SLACK_SIGNING_SECRET?.trim() || null;
}

// ── Microsoft Teams (Azure Bot / Bot Framework) ──────────────────────────────

export interface TeamsBotEnv {
  appId: string;
  appPassword: string;
  /** The Azure Bot's own Entra tenant (single-tenant bots). Null = multi-tenant (botframework.com). */
  appTenantId: string | null;
}

/** MICROSOFT_APP_ID / MICROSOFT_APP_PASSWORD / MICROSOFT_APP_TENANT_ID, or null when not configured. */
export function teamsBotEnv(): TeamsBotEnv | null {
  const appId = process.env.MICROSOFT_APP_ID?.trim();
  const appPassword = process.env.MICROSOFT_APP_PASSWORD?.trim();
  if (!appId || !appPassword) return null;
  const tenant = process.env.MICROSOFT_APP_TENANT_ID?.trim();
  return { appId, appPassword, appTenantId: tenant || null };
}

// ── Limits ───────────────────────────────────────────────────────────────────

/** Questions per Noviant user per minute through the bots (same as /api/ask). */
export const BOT_USER_RATE_LIMIT = { limit: 20, windowSec: 60 };
/** Messages per chat-platform user per minute before identity checks (link spam, floods). */
export const BOT_EXTERNAL_RATE_LIMIT = { limit: 30, windowSec: 60 };
/** A queued bot answer older than this is dropped instead of answered late. */
export const BOT_ANSWER_MAX_AGE_MS = 10 * 60_000;
/** Longest question accepted from Slack or Teams. */
export const BOT_MAX_QUESTION_CHARS = 4000;

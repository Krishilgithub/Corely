/**
 * Jira and Confluence webhooks (CON-05, CON-06).
 *
 * Two ways a delivery reaches POST /api/webhooks/atlassian:
 *
 * 1. Jira dynamic webhooks, registered by the connector for each Jira source with the source's own
 *    OAuth token (POST /rest/api/3/webhook, scope manage:jira-webhook; they expire after 30 days and
 *    the scheduled syncs refresh them). Atlassian signs deliveries to OAuth 2.0 apps with a JWT in the
 *    Authorization header, HS256 with the app's client secret
 *    (https://developer.atlassian.com/cloud/jira/platform/webhooks/#registering-a-webhook-using-the-rest-api--for-connect-and-oauth-2-0-apps-).
 *    The payload's `matchedWebhookIds` names the registrations, which map to sources
 *    (Source.config.jiraWebhookIds).
 * 2. Webhooks an admin adds by hand (Jira: Settings → System → WebHooks; Confluence: Settings →
 *    Webhooks), pointed at `/api/webhooks/atlassian?source=<sourceId>` with a secret. Atlassian then
 *    sends `X-Hub-Signature: sha256=<hex HMAC-SHA256(secret, raw body)>`. The secret is
 *    ATLASSIAN_WEBHOOK_SECRET (or an encrypted Source.config.webhookSecret). Confluence OAuth 2.0 apps
 *    cannot register webhooks through the API, so this is the only push path for Confluence.
 *
 * Either way the delivery only names what changed: deletions of Jira issues are applied at once,
 * everything else queues a hinted, debounced sync that re-reads the items (gone → removed).
 */
import { createHmac } from "node:crypto";
import { jwtVerify } from "jose";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";
import type { AtlassianClient } from "./atlassian-client";
import { jiraIssueId, type JiraSyncHint } from "./jira";
import type { ConfluenceSyncHint } from "./confluence";

export const ATLASSIAN_WEBHOOK_PATH = "/api/webhooks/atlassian";
export const JIRA_WEBHOOK_EVENTS = [
  "jira:issue_created",
  "jira:issue_updated",
  "jira:issue_deleted",
  "comment_created",
  "comment_updated",
  "comment_deleted",
];
/** Refresh registrations this long before they expire (they last 30 days). */
const REFRESH_BEFORE_MS = 10 * 24 * 3600_000;
const WEBHOOK_LIFETIME_MS = 30 * 24 * 3600_000;
/** Projects per registration (keeps the JQL filter short). */
const PROJECTS_PER_WEBHOOK = 50;

// ── Verification ─────────────────────────────────────────────────────────────

export function signAtlassianPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

/** `X-Hub-Signature: sha256=<hex>` from a manually configured webhook with a secret. */
export function verifyAtlassianSignature(rawBody: string, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  const value = header.trim();
  if (!/^sha256=[0-9a-f]{64}$/i.test(value)) return false;
  return safeEqual(value.toLowerCase(), signAtlassianPayload(rawBody, secret));
}

/**
 * JWT on a delivery to an OAuth 2.0 app: HS256 signed with the app's client secret, not expired.
 * Accepts `Authorization: JWT <token>` or `Bearer <token>`. Returns the claims, or null.
 */
export async function verifyAtlassianWebhookJwt(authorization: string | null | undefined, clientSecret: string | null | undefined): Promise<Record<string, unknown> | null> {
  if (!authorization || !clientSecret) return null;
  const m = /^(?:JWT|Bearer)\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authorization.trim());
  if (!m) return null;
  try {
    const { payload } = await jwtVerify(m[1], new TextEncoder().encode(clientSecret), { algorithms: ["HS256"], clockTolerance: 60 });
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ── Routing ──────────────────────────────────────────────────────────────────

/** The site a delivery came from: a cloud id in an api.atlassian.com URL, or a *.atlassian.net host. */
export function payloadSite(payload: unknown): { cloudId?: string; host?: string } {
  const text = JSON.stringify(payload ?? {}).slice(0, 200_000);
  const cloudId = /api\.atlassian\.com\/ex\/(?:jira|confluence)\/([0-9a-f-]{36})/i.exec(text)?.[1];
  const host = /https?:\/\/([a-z0-9-]+\.(?:atlassian\.net|jira\.com|jira-dev\.com))\//i.exec(text)?.[1];
  return { cloudId: cloudId?.toLowerCase(), host: host?.toLowerCase() };
}

export function siteMatches(config: unknown, site: { cloudId?: string; host?: string }): boolean {
  const c = (config ?? {}) as { cloudId?: string; siteUrl?: string };
  if (site.cloudId && c.cloudId?.toLowerCase() === site.cloudId) return true;
  if (site.host && c.siteUrl) {
    try {
      return new URL(c.siteUrl).host.toLowerCase() === site.host;
    } catch {
      return false;
    }
  }
  return false;
}

// ── Planning ─────────────────────────────────────────────────────────────────

export interface AtlassianWebhookPayload {
  webhookEvent?: string;
  matchedWebhookIds?: Array<number | string>;
  timestamp?: number;
  issue?: { id?: string | number; key?: string; fields?: { project?: { id?: string } } };
  comment?: { id?: string | number; parent?: { id?: string | number }; container?: { id?: string | number }; container_id?: string | number };
  project?: { id?: string | number };
  // Confluence
  page?: { id?: string | number };
  blog?: { id?: string | number };
  blogpost?: { id?: string | number };
  attachment?: { id?: string | number; container?: { id?: string | number }; containerId?: string | number };
  attachedTo?: { id?: string | number };
  space?: { key?: string; id?: string | number };
}

export interface JiraEventPlan {
  deleteExternalIds: string[];
  hint: JiraSyncHint | null;
}

export function planJiraEvent(payload: AtlassianWebhookPayload): JiraEventPlan | null {
  const event = payload.webhookEvent ?? "";
  const issueId = payload.issue?.id != null ? String(payload.issue.id) : null;
  if (event === "jira:issue_deleted" && issueId) return { deleteExternalIds: [jiraIssueId(issueId)], hint: null };
  if (issueId && (event.startsWith("jira:issue_") || event.startsWith("comment_") || event.startsWith("issuelink_") || event.startsWith("worklog_"))) {
    return { deleteExternalIds: [], hint: { provider: "jira", issueIds: [issueId] } };
  }
  if (event.startsWith("project_")) return { deleteExternalIds: [], hint: { provider: "jira", projects: true } };
  return null;
}

const idOf = (v: { id?: string | number } | undefined | null) => (v?.id != null && /^\d+$/.test(String(v.id)) ? String(v.id) : null);

/**
 * Confluence deliveries carry the page/blog post (or the comment/attachment with its container).
 * Event names vary between webhook kinds, so we only take ids and let the sync re-read them.
 */
export function planConfluenceEvent(payload: AtlassianWebhookPayload): ConfluenceSyncHint | null {
  const ids = [
    idOf(payload.page),
    idOf(payload.blog),
    idOf(payload.blogpost),
    idOf(payload.comment?.parent),
    idOf(payload.comment?.container),
    payload.comment?.container_id != null ? idOf({ id: payload.comment.container_id }) : null,
    idOf(payload.attachment?.container),
    payload.attachment?.containerId != null ? idOf({ id: payload.attachment.containerId }) : null,
    idOf(payload.attachedTo),
  ].filter((x): x is string => Boolean(x));
  if (ids.length) return { provider: "confluence", contentIds: [...new Set(ids)] };
  if (payload.space) return { provider: "confluence", spaces: true };
  return null;
}

export function mergeJiraHints(current: unknown, next: JiraSyncHint): JiraSyncHint {
  const a = (current as Partial<JiraSyncHint> | null) ?? null;
  if (!a || a.provider !== "jira") return next;
  return { provider: "jira", issueIds: unionList(a.issueIds, next.issueIds), projects: Boolean(a.projects || next.projects) || undefined };
}

export function mergeConfluenceHints(current: unknown, next: ConfluenceSyncHint): ConfluenceSyncHint {
  const a = (current as Partial<ConfluenceSyncHint> | null) ?? null;
  if (!a || a.provider !== "confluence") return next;
  return { provider: "confluence", contentIds: unionList(a.contentIds, next.contentIds), spaces: Boolean(a.spaces || next.spaces) || undefined };
}

// ── Jira dynamic webhook registration ────────────────────────────────────────

export interface JiraWebhookState {
  ids: number[];
  projectIds: string[];
  url: string;
  expiresAt?: string;
  error?: string;
  checkedAt?: string;
}

function readState(config: Record<string, unknown>): JiraWebhookState | null {
  const s = config.jiraWebhooks as Partial<JiraWebhookState> | undefined;
  return s && Array.isArray(s.ids) && Array.isArray(s.projectIds) && typeof s.url === "string" ? (s as JiraWebhookState) : null;
}

/** Merge into Source.config without clobbering settings someone saved meanwhile. */
async function patchConfig(sourceId: string, patch: Record<string, unknown>): Promise<void> {
  const row = await prisma.source.findUnique({ where: { id: sourceId }, select: { config: true } });
  if (!row) return;
  await prisma.source.update({ where: { id: sourceId }, data: { config: { ...((row.config ?? {}) as Record<string, unknown>), ...patch } as object } });
}

/**
 * Register (or refresh) this Jira source's dynamic webhooks for its projects. Re-registers when the
 * project list or the callback URL changed; refreshes when expiry is near; otherwise does nothing.
 */
export async function ensureJiraWebhooks(client: AtlassianClient, sourceId: string, projectIds: string[], now = Date.now()): Promise<JiraWebhookState | null> {
  if (!process.env.ATLASSIAN_CLIENT_SECRET?.trim()) return null; // deliveries could not be verified
  const row = await prisma.source.findUnique({ where: { id: sourceId }, select: { config: true } });
  if (!row) return null;
  const state = readState((row.config ?? {}) as Record<string, unknown>);
  const url = appUrl(ATLASSIAN_WEBHOOK_PATH);
  const wanted = [...new Set(projectIds)].sort();
  const same = state && state.url === url && state.projectIds.join(",") === wanted.join(",") && state.ids.length > 0;

  try {
    if (same && state.expiresAt && Date.parse(state.expiresAt) - now > REFRESH_BEFORE_MS) return state;
    if (same) {
      const res = await client.json<{ expirationDate?: string | number }>("/rest/api/3/webhook/refresh", { method: "PUT", body: { webhookIds: state.ids } });
      const expiresAt = res.expirationDate ? new Date(res.expirationDate).toISOString() : new Date(now + WEBHOOK_LIFETIME_MS).toISOString();
      const next = { ...state, expiresAt, checkedAt: new Date(now).toISOString() };
      await patchConfig(sourceId, { jiraWebhooks: next, jiraWebhookIds: next.ids });
      return next;
    }
    if (state?.ids.length) {
      await client.json("/rest/api/3/webhook", { method: "DELETE", body: { webhookIds: state.ids } }).catch(() => undefined);
    }
    const ids: number[] = [];
    const errors: string[] = [];
    if (wanted.length) {
      const webhooks = [];
      for (let i = 0; i < wanted.length; i += PROJECTS_PER_WEBHOOK) {
        webhooks.push({ events: JIRA_WEBHOOK_EVENTS, jqlFilter: `project IN (${wanted.slice(i, i + PROJECTS_PER_WEBHOOK).join(", ")})` });
      }
      const res = await client.json<{ webhookRegistrationResult?: Array<{ createdWebhookId?: number; errors?: string[] }> }>("/rest/api/3/webhook", {
        method: "POST",
        body: { url, webhooks },
      });
      for (const r of res.webhookRegistrationResult ?? []) {
        if (typeof r.createdWebhookId === "number") ids.push(r.createdWebhookId);
        else if (r.errors?.length) errors.push(...r.errors);
      }
    }
    const next: JiraWebhookState = {
      ids,
      projectIds: wanted,
      url,
      expiresAt: new Date(now + WEBHOOK_LIFETIME_MS).toISOString(),
      checkedAt: new Date(now).toISOString(),
      ...(errors.length ? { error: errors.join("; ").slice(0, 300) } : {}),
    };
    await patchConfig(sourceId, { jiraWebhooks: next, jiraWebhookIds: ids });
    return next;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await patchConfig(sourceId, {
      jiraWebhooks: { ids: state?.ids ?? [], projectIds: state?.projectIds ?? [], url, error: message, checkedAt: new Date(now).toISOString() },
    });
    throw err;
  }
}

/** Remove a source's dynamic webhooks (on disconnect). Best effort. */
export async function deleteJiraWebhooks(client: AtlassianClient, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await client.json("/rest/api/3/webhook", { method: "DELETE", body: { webhookIds: ids } });
}

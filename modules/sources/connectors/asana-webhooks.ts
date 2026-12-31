/**
 * Asana webhooks (https://developers.asana.com/docs/webhooks-guide), one per indexed project.
 *
 * Creating one (POST /webhooks) makes Asana call our target at once with an `X-Hook-Secret` header
 * (the handshake); we must answer 200 echoing it, and Asana then signs every delivery with
 * `X-Hook-Signature` = hex HMAC-SHA256(that secret, raw body). Anyone can POST a fake handshake, so a
 * handshake is accepted only for a webhook we are creating right now: the target URL carries a one-time
 * token whose sha256 we stored just before the call (config.asanaHooks[projectGid].handshakeToken, valid
 * 10 minutes, cleared on use). The secret is stored encrypted next to it (`hookSecret`); both key names
 * are stripped by publicSourceConfig.
 *
 * Deliveries hold compact events only: deleted tasks are removed at once; everything else queues a
 * hinted, debounced `source.sync` that fetches the named tasks and reads the project's event stream.
 *
 * Webhooks are created by the sync (needs an https NEXT_PUBLIC_APP_URL Asana can reach; off with
 * ASANA_WEBHOOKS=false) and deleted when their project leaves the index or the source is disconnected.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { decrypt, encrypt } from "@/lib/crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";
import {
  ASANA_OAUTH,
  errorSummary,
  providerClientForSource,
  publicHttpsBase,
  readJson,
  setSourceConfigEntry,
  type ProviderClient,
} from "./asana-dropbox-box-oauth";
import { asanaUrl, type AsanaEvent, type AsanaProject, type AsanaSyncHint } from "./asana";

export const ASANA_HOOKS_KEY = "asanaHooks";
const HANDSHAKE_TTL_MS = 10 * 60_000;
const RETRY_FAILED_AFTER_MS = 24 * 3600_000;
const MAX_CREATES_PER_RUN = 25;

export interface AsanaHookEntry {
  webhookGid?: string;
  /** Encrypted X-Hook-Secret from the handshake. */
  hookSecret?: string;
  /** sha256 of the one-time token in the target URL, while a handshake is expected. */
  handshakeToken?: string;
  requestedAt?: string;
  failedAt?: string;
  error?: string;
}

export function signAsanaPayload(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/** X-Hook-Signature check, constant time. */
export function verifyAsanaSignature(rawBody: string, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  return safeEqual(header.trim().toLowerCase(), signAsanaPayload(rawBody, secret));
}

export function hashHandshakeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function asanaWebhookTarget(sourceId: string, projectGid: string, token: string): string {
  const q = new URLSearchParams({ source: sourceId, project: projectGid, token });
  return appUrl(`/api/webhooks/asana?${q.toString()}`);
}

export function readAsanaHooks(config: unknown): Record<string, AsanaHookEntry> {
  const hooks = (config as Record<string, unknown> | null)?.[ASANA_HOOKS_KEY];
  return hooks && typeof hooks === "object" && !Array.isArray(hooks) ? (hooks as Record<string, AsanaHookEntry>) : {};
}

export function hookSecretOf(entry: AsanaHookEntry | undefined): string | null {
  if (!entry?.hookSecret) return null;
  try {
    return decrypt(entry.hookSecret);
  } catch {
    return null;
  }
}

async function hooksOf(sourceId: string): Promise<Record<string, AsanaHookEntry>> {
  const row = await prisma.source.findUnique({ where: { id: sourceId }, select: { config: true } });
  return readAsanaHooks(row?.config);
}

/**
 * The handshake Asana sends while we create a webhook. True (and the secret stored) only when the
 * token matches the one we are waiting for on this source and project.
 */
export async function acceptAsanaHandshake(input: { sourceId: string; projectGid: string; token: string | null; secret: string; now?: number }): Promise<boolean> {
  if (!input.token || !input.secret || input.secret.length > 512) return false;
  const source = await prisma.source.findUnique({ where: { id: input.sourceId }, select: { type: true, config: true } });
  if (!source || source.type !== "asana") return false;
  const entry = readAsanaHooks(source.config)[input.projectGid];
  if (!entry?.handshakeToken || entry.hookSecret) return false;
  const requested = entry.requestedAt ? Date.parse(entry.requestedAt) : NaN;
  if (!Number.isFinite(requested) || (input.now ?? Date.now()) - requested > HANDSHAKE_TTL_MS) return false;
  if (!safeEqual(hashHandshakeToken(input.token), entry.handshakeToken)) return false;
  const rest: AsanaHookEntry = { ...entry };
  delete rest.handshakeToken;
  await setSourceConfigEntry(input.sourceId, ASANA_HOOKS_KEY, input.projectGid, { ...rest, hookSecret: encrypt(input.secret) });
  return true;
}

/** Create webhooks for indexed projects that lack one; delete those of projects no longer indexed. */
export async function ensureAsanaWebhooks(input: { sourceId: string; client: ProviderClient; projects: AsanaProject[]; now?: number }): Promise<void> {
  if (process.env.ASANA_WEBHOOKS === "false" || !publicHttpsBase(appUrl())) return;
  const now = input.now ?? Date.now();
  const live = new Map(input.projects.map(p => [p.gid, p]));
  const hooks = await hooksOf(input.sourceId);

  for (const [projectGid, entry] of Object.entries(hooks)) {
    if (live.has(projectGid)) continue;
    if (entry.webhookGid) await deleteAsanaWebhook(input.client, entry.webhookGid);
    await setSourceConfigEntry(input.sourceId, ASANA_HOOKS_KEY, projectGid, null);
  }

  let created = 0;
  for (const project of input.projects) {
    if (created >= MAX_CREATES_PER_RUN) break;
    if (project.archived) continue;
    const entry = hooks[project.gid];
    if (entry?.webhookGid && entry.hookSecret) continue;
    if (entry?.failedAt && now - Date.parse(entry.failedAt) < RETRY_FAILED_AFTER_MS) continue;
    created++;
    const token = randomBytes(24).toString("hex");
    await setSourceConfigEntry(input.sourceId, ASANA_HOOKS_KEY, project.gid, { handshakeToken: hashHandshakeToken(token), requestedAt: new Date(now).toISOString() });
    const res = await input.client.fetch(asanaUrl("/webhooks"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ data: { resource: project.gid, target: asanaWebhookTarget(input.sourceId, project.gid, token) } }),
    });
    const body = (await readJson(res)) as { data?: { gid?: string } } | null;
    // The handshake has run by now (Asana calls the target before answering); keep what it stored.
    const fresh = (await hooksOf(input.sourceId))[project.gid] ?? {};
    if (res.ok && body?.data?.gid && fresh.hookSecret) {
      const rest: AsanaHookEntry = { ...fresh };
      delete rest.handshakeToken;
      delete rest.failedAt;
      delete rest.error;
      await setSourceConfigEntry(input.sourceId, ASANA_HOOKS_KEY, project.gid, { ...rest, webhookGid: body.data.gid });
    } else {
      if (res.ok && body?.data?.gid) await deleteAsanaWebhook(input.client, body.data.gid);
      const error = (res.ok ? "handshake was not received" : errorSummary(body) || `HTTP ${res.status}`).slice(0, 200);
      await setSourceConfigEntry(input.sourceId, ASANA_HOOKS_KEY, project.gid, { failedAt: new Date(now).toISOString(), error });
      // 403: the app may not create webhooks (scope) — no point trying the other projects this run.
      if (res.status === 403 || res.status === 401) break;
    }
  }
}

async function deleteAsanaWebhook(client: ProviderClient, webhookGid: string): Promise<boolean> {
  const res = await client.fetch(asanaUrl(`/webhooks/${webhookGid}`), { method: "DELETE" });
  await res.body?.cancel().catch(() => undefined);
  return res.ok || res.status === 404;
}

/** Disconnect clean-up: delete every webhook Noviant created for this source. Best effort, never throws. */
export async function removeAsanaWebhooks(source: { id: string; config: unknown }): Promise<"removed" | "none" | "failed"> {
  const hooks = Object.values(readAsanaHooks(source.config)).filter(h => h.webhookGid);
  if (hooks.length === 0) return "none";
  try {
    const client = await providerClientForSource(ASANA_OAUTH, source.id);
    let ok = true;
    for (const h of hooks) ok = (await deleteAsanaWebhook(client, h.webhookGid!)) && ok;
    return ok ? "removed" : "failed";
  } catch (err) {
    console.warn("[Asana] Webhook clean-up failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

// ── Deliveries ───────────────────────────────────────────────────────────────

export interface AsanaWebhookPlan {
  deletedTaskGids: string[];
  hint: AsanaSyncHint | null;
}

export function planAsanaWebhook(projectGid: string, events: AsanaEvent[]): AsanaWebhookPlan {
  const deleted = new Set<string>();
  const tasks = new Set<string>();
  let relevant = false;
  for (const e of events) {
    const type = e.resource?.resource_type;
    const gid = e.resource?.gid;
    if (!type || !gid) continue;
    if (type === "task") {
      relevant = true;
      if (e.action === "deleted") deleted.add(gid);
      else tasks.add(gid);
      if (e.parent?.resource_type === "task" && e.parent.gid) tasks.add(e.parent.gid);
    } else if (type === "story") {
      if (e.parent?.resource_type === "task" && e.parent.gid) {
        relevant = true;
        tasks.add(e.parent.gid);
      }
    } else if (type === "project" || type === "project_status" || type === "status_update" || type === "section") {
      relevant = true;
    }
  }
  for (const gid of deleted) tasks.delete(gid);
  return {
    deletedTaskGids: [...deleted],
    hint: relevant ? { provider: "asana", taskGids: [...tasks], projectGids: [projectGid] } : null,
  };
}

export function mergeAsanaHints(current: unknown, next: AsanaSyncHint): AsanaSyncHint {
  const a = (current as Partial<AsanaSyncHint> | null) ?? null;
  if (!a || a.provider !== "asana") return next;
  return { provider: "asana", taskGids: unionList(a.taskGids, next.taskGids), projectGids: unionList(a.projectGids, next.projectGids) };
}

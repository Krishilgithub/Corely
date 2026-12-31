/**
 * Box webhooks v2 (https://developer.box.com/guides/webhooks/v2/).
 *
 * The sync creates one webhook per top-level folder (Box does not allow one on All Files, folder "0"),
 * addressed to /api/webhooks/box?source=<sourceId>. Box signs every delivery with the app's two
 * signature keys (Developer Console → Webhooks → Manage signature keys):
 *   box-signature-primary / box-signature-secondary = base64(HMAC-SHA256(key, raw body + box-delivery-timestamp))
 * A delivery is accepted when either signature matches its key (keys can be rotated one at a time) and
 * the timestamp is within 10 minutes. Created webhook ids are kept in config.boxWebhooks[folderId] so a
 * delivery is only applied to the source that owns that webhook.
 *
 * Off when neither BOX_WEBHOOK_PRIMARY_KEY nor BOX_WEBHOOK_SECONDARY_KEY is set, or with BOX_WEBHOOKS=false.
 */
import { createHmac } from "node:crypto";
import { appUrl } from "@/lib/app-url";
import { prisma } from "@/lib/db";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";
import {
  BOX_OAUTH,
  errorSummary,
  providerClientForSource,
  publicHttpsBase,
  readJson,
  setSourceConfigEntry,
  type ProviderClient,
} from "./asana-dropbox-box-oauth";
import { boxUrl, type BoxSyncHint } from "./box";

export const BOX_HOOKS_KEY = "boxWebhooks";
export const BOX_WEBHOOK_TOLERANCE_MS = 10 * 60_000;
const MAX_CREATES_PER_RUN = 25;
const RETRY_FAILED_AFTER_MS = 24 * 3600_000;

export const BOX_TRIGGERS = [
  "FILE.UPLOADED", "FILE.TRASHED", "FILE.DELETED", "FILE.RESTORED", "FILE.COPIED", "FILE.MOVED", "FILE.RENAMED",
  "FOLDER.CREATED", "FOLDER.RENAMED", "FOLDER.TRASHED", "FOLDER.DELETED", "FOLDER.RESTORED", "FOLDER.COPIED", "FOLDER.MOVED",
  "COLLABORATION.CREATED", "COLLABORATION.ACCEPTED", "COLLABORATION.REMOVED", "COLLABORATION.UPDATED",
  "SHARED_LINK.CREATED", "SHARED_LINK.UPDATED", "SHARED_LINK.DELETED",
];

export interface BoxHookEntry {
  webhookId?: string;
  createdAt?: string;
  failedAt?: string;
  error?: string;
}

export function boxWebhookKeys(): { primary: string | null; secondary: string | null } {
  return {
    primary: process.env.BOX_WEBHOOK_PRIMARY_KEY?.trim() || null,
    secondary: process.env.BOX_WEBHOOK_SECONDARY_KEY?.trim() || null,
  };
}

export function signBoxPayload(rawBody: string, timestamp: string, key: string): string {
  return createHmac("sha256", key).update(rawBody).update(timestamp).digest("base64");
}

/** Box v2 signature check: either key, constant time, and a fresh delivery timestamp. */
export function verifyBoxSignature(input: {
  rawBody: string;
  timestamp: string | null;
  primary: string | null;
  secondary: string | null;
  keys: { primary: string | null; secondary: string | null };
  now?: number;
}): boolean {
  const { rawBody, timestamp, keys } = input;
  if (!timestamp || (!keys.primary && !keys.secondary)) return false;
  const ts = Date.parse(timestamp);
  if (!Number.isFinite(ts) || Math.abs((input.now ?? Date.now()) - ts) > BOX_WEBHOOK_TOLERANCE_MS) return false;
  const primaryOk = !!keys.primary && safeEqual(input.primary?.trim(), signBoxPayload(rawBody, timestamp, keys.primary));
  const secondaryOk = !!keys.secondary && safeEqual(input.secondary?.trim(), signBoxPayload(rawBody, timestamp, keys.secondary));
  return primaryOk || secondaryOk;
}

export function readBoxHooks(config: unknown): Record<string, BoxHookEntry> {
  const hooks = (config as Record<string, unknown> | null)?.[BOX_HOOKS_KEY];
  return hooks && typeof hooks === "object" && !Array.isArray(hooks) ? (hooks as Record<string, BoxHookEntry>) : {};
}

export function boxWebhookAddress(sourceId: string): string {
  return appUrl(`/api/webhooks/box?source=${encodeURIComponent(sourceId)}`);
}

async function findExistingWebhook(client: ProviderClient, folderId: string, address: string): Promise<string | null> {
  let marker: string | null = null;
  for (let i = 0; i < 20; i++) {
    const page: { entries?: Array<{ id: string; target?: { id?: string; type?: string } }>; next_marker?: string | null } = await client.json(
      boxUrl("/webhooks", { limit: 1000, marker })
    );
    for (const hook of page.entries ?? []) {
      if (hook.target?.type !== "folder" || hook.target.id !== folderId) continue;
      const full = await client.json<{ address?: string }>(boxUrl(`/webhooks/${hook.id}`));
      if (full.address === address) return hook.id;
    }
    marker = page.next_marker ?? null;
    if (!marker) break;
  }
  return null;
}

/** Create webhooks for the given folders; delete the ones for folders no longer indexed. */
export async function ensureBoxWebhooks(input: { sourceId: string; client: ProviderClient; folderIds: string[]; now?: number }): Promise<void> {
  const keys = boxWebhookKeys();
  if (process.env.BOX_WEBHOOKS === "false" || (!keys.primary && !keys.secondary) || !publicHttpsBase(appUrl())) return;
  const now = input.now ?? Date.now();
  const row = await prisma.source.findUnique({ where: { id: input.sourceId }, select: { config: true } });
  const hooks = readBoxHooks(row?.config);
  const wanted = new Set(input.folderIds.filter(id => id !== "0"));
  const address = boxWebhookAddress(input.sourceId);

  for (const [folderId, entry] of Object.entries(hooks)) {
    if (wanted.has(folderId)) continue;
    if (entry.webhookId) await deleteBoxWebhook(input.client, entry.webhookId);
    await setSourceConfigEntry(input.sourceId, BOX_HOOKS_KEY, folderId, null);
  }

  let created = 0;
  for (const folderId of wanted) {
    if (created >= MAX_CREATES_PER_RUN) break;
    const entry = hooks[folderId];
    if (entry?.webhookId) continue;
    if (entry?.failedAt && now - Date.parse(entry.failedAt) < RETRY_FAILED_AFTER_MS) continue;
    created++;
    const res = await input.client.fetch(boxUrl("/webhooks"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: { id: folderId, type: "folder" }, address, triggers: BOX_TRIGGERS }),
    });
    const body = (await readJson(res)) as { id?: string } | null;
    let webhookId = res.ok ? body?.id ?? null : null;
    // 409: this app already has a webhook on the folder for this user (e.g. config lost): reuse ours.
    if (res.status === 409) webhookId = await findExistingWebhook(input.client, folderId, address);
    if (webhookId) {
      await setSourceConfigEntry(input.sourceId, BOX_HOOKS_KEY, folderId, { webhookId, createdAt: new Date(now).toISOString() });
    } else {
      await setSourceConfigEntry(input.sourceId, BOX_HOOKS_KEY, folderId, {
        failedAt: new Date(now).toISOString(),
        error: (errorSummary(body) || `HTTP ${res.status}`).slice(0, 200),
      });
      if (res.status === 403 || res.status === 401) break; // missing manage_webhook scope: stop for this run
    }
  }
}

async function deleteBoxWebhook(client: ProviderClient, webhookId: string): Promise<boolean> {
  const res = await client.fetch(boxUrl(`/webhooks/${webhookId}`), { method: "DELETE" });
  await res.body?.cancel().catch(() => undefined);
  return res.ok || res.status === 404;
}

/** Disconnect clean-up: delete the webhooks Noviant created for this source. Best effort, never throws. */
export async function removeBoxWebhooks(source: { id: string; config: unknown }): Promise<"removed" | "none" | "failed"> {
  const hooks = Object.values(readBoxHooks(source.config)).filter(h => h.webhookId);
  if (hooks.length === 0) return "none";
  try {
    const client = await providerClientForSource(BOX_OAUTH, source.id);
    let ok = true;
    for (const h of hooks) ok = (await deleteBoxWebhook(client, h.webhookId!)) && ok;
    return ok ? "removed" : "failed";
  } catch (err) {
    console.warn("[Box] Webhook clean-up failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

// ── Deliveries ───────────────────────────────────────────────────────────────

export interface BoxWebhookPayload {
  type?: string;
  trigger?: string;
  webhook?: { id?: string };
  source?: { id?: string; type?: string; item?: { id?: string; type?: string } | null } | null;
}

export interface BoxWebhookPlan {
  trashedFileIds: string[];
  trashedFolderIds: string[];
  hint: BoxSyncHint | null;
}

export function planBoxWebhook(payload: BoxWebhookPayload): BoxWebhookPlan {
  const plan: BoxWebhookPlan = { trashedFileIds: [], trashedFolderIds: [], hint: null };
  const trigger = payload.trigger ?? "";
  let item = payload.source ?? null;
  // Collaboration events name the collaboration; the item it is on is what changed access.
  if (item?.type === "collaboration") item = item.item ? { id: item.item.id, type: item.item.type } : null;
  if (!item?.id || (item.type !== "file" && item.type !== "folder")) return plan;
  const gone = trigger.endsWith(".TRASHED") || trigger.endsWith(".DELETED");
  if (item.type === "file") {
    if (gone) plan.trashedFileIds.push(item.id);
    else plan.hint = { provider: "box", fileIds: [item.id] };
  } else if (gone) plan.trashedFolderIds.push(item.id);
  else plan.hint = { provider: "box", folderIds: [item.id] };
  return plan;
}

export function mergeBoxHints(current: unknown, next: BoxSyncHint): BoxSyncHint {
  const a = (current as Partial<BoxSyncHint> | null) ?? null;
  if (!a || a.provider !== "box") return next;
  return { provider: "box", fileIds: unionList(a.fileIds, next.fileIds), folderIds: unionList(a.folderIds, next.folderIds, 50) };
}

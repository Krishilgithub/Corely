/**
 * Zendesk webhooks (https://developer.zendesk.com/documentation/webhooks/verifying/).
 *
 * Signature: `X-Zendesk-Webhook-Signature` = base64(HMAC-SHA256(signing secret, timestamp + raw body)),
 * with the timestamp from `X-Zendesk-Webhook-Signature-Timestamp`. Each webhook has its own signing
 * secret; Noviant creates its webhooks through the API on the first sync (needs a Zendesk admin) and
 * stores their secrets encrypted in Source.config.webhook. The endpoint URL carries the source id
 * (`/api/webhooks/zendesk?source=<id>`): it only selects which stored secrets to try.
 *
 * Two webhooks per account, because one webhook cannot serve both triggers and event subscriptions:
 *  - tickets: subscribed to "conditional_ticket_events" and called by a trigger on every ticket
 *    create/update, with the body {"ticket_id": "{{ticket.id}}"};
 *  - articles: subscribed to Help Center article events (published, unpublished, changed).
 */
import { createHmac } from "node:crypto";
import { encrypt, decrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { safeEqual } from "@/lib/webhooks/verify";
import { HttpError } from "@/lib/retry";
import { unionList } from "./github-linear-sync-hints";
import { zendeskClientForSource, type ZendeskClient } from "./zendesk-client";

/** Deliveries signed more than this far from now are refused (replay). */
export const ZENDESK_WEBHOOK_TOLERANCE_MS = 10 * 60_000;
/** Retry creating the webhooks this often after a failure (e.g. the connecting user is not an admin). */
export const ZENDESK_WEBHOOK_RETRY_MS = 7 * 24 * 3600_000;

export const ZENDESK_ARTICLE_EVENTS = [
  "zen:event-type:article.published",
  "zen:event-type:article.unpublished",
  "zen:event-type:article.subject_changed",
  "zen:event-type:article.body_changed",
];

export function signZendeskPayload(rawBody: string, timestamp: string, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}${rawBody}`).digest("base64");
}

export function verifyZendeskSignature(
  rawBody: string,
  signature: string | null | undefined,
  timestamp: string | null | undefined,
  secret: string | null | undefined,
  now = Date.now()
): boolean {
  if (!signature || !timestamp || !secret) return false;
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at) || Math.abs(now - at) > ZENDESK_WEBHOOK_TOLERANCE_MS) return false;
  return safeEqual(signature.trim(), signZendeskPayload(rawBody, timestamp, secret));
}

export interface ZendeskSyncHint {
  provider: "zendesk";
  ticketIds?: number[];
  articleIds?: number[];
}

export function readZendeskHint(value: unknown): ZendeskSyncHint | null {
  const v = value as Partial<ZendeskSyncHint> | null;
  return v && v.provider === "zendesk" ? (v as ZendeskSyncHint) : null;
}

export function mergeZendeskHints(current: unknown, next: ZendeskSyncHint): ZendeskSyncHint {
  const a = readZendeskHint(current);
  if (!a) return next;
  return { provider: "zendesk", ticketIds: unionList(a.ticketIds, next.ticketIds), articleIds: unionList(a.articleIds, next.articleIds) };
}

const toId = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,19}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** What a delivery asks for: a ticket (trigger body) or an article (event subscription). */
export function planZendeskEvent(payload: unknown): ZendeskSyncHint | null {
  const p = (payload ?? {}) as { ticket_id?: unknown; type?: unknown; detail?: { id?: unknown }; event?: { id?: unknown } };
  const ticketId = toId(p.ticket_id);
  if (ticketId) return { provider: "zendesk", ticketIds: [ticketId] };
  if (typeof p.type === "string" && p.type.startsWith("zen:event-type:article.")) {
    const articleId = toId(p.detail?.id);
    if (articleId) return { provider: "zendesk", articleIds: [articleId] };
  }
  return null;
}

// ── Stored webhook state (Source.config.webhook) ────────────────────────────

export interface ZendeskWebhookState {
  status: "active" | "unavailable";
  ticketsWebhookId?: string;
  triggerId?: string;
  articlesWebhookId?: string;
  /** Encrypted signing secrets of the webhooks above. */
  secrets?: string[];
  error?: string;
  checkedAt?: string;
}

export function readZendeskWebhookState(config: unknown): ZendeskWebhookState | null {
  const w = (config as { webhook?: unknown } | null)?.webhook as Partial<ZendeskWebhookState> | undefined;
  return w && (w.status === "active" || w.status === "unavailable") ? (w as ZendeskWebhookState) : null;
}

/** Decrypted signing secrets of a source's webhooks (bad ciphertexts are skipped). */
export function zendeskWebhookSecrets(config: unknown): string[] {
  const out: string[] = [];
  for (const enc of readZendeskWebhookState(config)?.secrets ?? []) {
    try {
      out.push(decrypt(enc));
    } catch {
      /* rotated key or tampered value: unusable */
    }
  }
  return out;
}

export function zendeskWebhookUrl(sourceId: string): string {
  return appUrl(`/api/webhooks/zendesk?source=${encodeURIComponent(sourceId)}`);
}

async function signingSecret(client: ZendeskClient, webhookId: string): Promise<string> {
  const data = await client.get<{ signing_secret?: { secret?: string } }>(`/api/v2/webhooks/${encodeURIComponent(webhookId)}/signing_secret`);
  const secret = data.signing_secret?.secret;
  if (!secret) throw new Error("Zendesk returned no signing secret for the webhook");
  return secret;
}

/**
 * Create Noviant's webhooks and ticket trigger in the account (needs a Zendesk admin). Returns the
 * state to store; failures are recorded (status "unavailable") and the scheduled sync keeps working.
 */
export async function ensureZendeskWebhooks(client: ZendeskClient, sourceId: string, current: ZendeskWebhookState | null, now = Date.now()): Promise<ZendeskWebhookState | null> {
  if (current?.status === "active") return null;
  if (current?.status === "unavailable" && current.checkedAt && now - Date.parse(current.checkedAt) < ZENDESK_WEBHOOK_RETRY_MS) return null;

  const endpoint = zendeskWebhookUrl(sourceId);
  try {
    const tickets = await client.post<{ webhook?: { id?: string } }>("/api/v2/webhooks", {
      webhook: {
        name: `Noviant sync (tickets) ${sourceId.slice(0, 8)}`,
        endpoint,
        http_method: "POST",
        request_format: "json",
        status: "active",
        subscriptions: ["conditional_ticket_events"],
      },
    });
    const ticketsWebhookId = tickets.webhook?.id;
    if (!ticketsWebhookId) throw new Error("Zendesk did not return the webhook id");
    const secrets = [encrypt(await signingSecret(client, ticketsWebhookId))];

    // Trigger categories are mandatory in newer accounts: use the first one when they exist.
    let categoryId: string | undefined;
    try {
      const cats = await client.get<{ trigger_categories?: Array<{ id: string | number }> }>("/api/v2/trigger_categories");
      const first = cats.trigger_categories?.[0]?.id;
      categoryId = first !== undefined ? String(first) : undefined;
    } catch (err) {
      if (!(err instanceof HttpError) || (err.status !== 404 && err.status !== 403)) throw err;
    }
    const trigger = await client.post<{ trigger?: { id?: number | string } }>("/api/v2/triggers", {
      trigger: {
        title: "Noviant: keep tickets in sync",
        description: "Tells Noviant when a ticket changes so answers stay current. Created by the Noviant Zendesk connection.",
        ...(categoryId ? { category_id: categoryId } : {}),
        conditions: {
          all: [],
          any: [
            { field: "update_type", operator: "is", value: "Create" },
            { field: "update_type", operator: "is", value: "Change" },
          ],
        },
        actions: [{ field: "notification_webhook", value: [ticketsWebhookId, JSON.stringify({ ticket_id: "{{ticket.id}}" })] }],
      },
    });

    let articlesWebhookId: string | undefined;
    try {
      const articles = await client.post<{ webhook?: { id?: string } }>("/api/v2/webhooks", {
        webhook: {
          name: `Noviant sync (articles) ${sourceId.slice(0, 8)}`,
          endpoint,
          http_method: "POST",
          request_format: "json",
          status: "active",
          subscriptions: ZENDESK_ARTICLE_EVENTS,
        },
      });
      articlesWebhookId = articles.webhook?.id;
      if (articlesWebhookId) secrets.push(encrypt(await signingSecret(client, articlesWebhookId)));
    } catch (err) {
      // No Help Center (or no article events on this plan): tickets still work; articles sync on schedule.
      console.warn("[Zendesk] Article webhook not created:", err instanceof Error ? err.message : err);
    }

    return {
      status: "active",
      ticketsWebhookId,
      triggerId: trigger.trigger?.id !== undefined ? String(trigger.trigger.id) : undefined,
      articlesWebhookId,
      secrets,
      checkedAt: new Date(now).toISOString(),
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : null;
    const error =
      status === 403 || status === 401
        ? "Live updates need a Zendesk admin to connect: Noviant syncs on a schedule instead."
        : `Live updates could not be set up (${err instanceof Error ? err.message.slice(0, 160) : "unknown error"}); Noviant syncs on a schedule instead.`;
    return { status: "unavailable", error, checkedAt: new Date(now).toISOString() };
  }
}

/**
 * Remove the ticket trigger and the webhooks Noviant created in the Zendesk account, for when the
 * source is disconnected (DELETE /api/sources/:id). Best effort and never throws: 404 means already
 * gone. Run it before the source row (and its tokens) is deleted.
 */
export async function removeZendeskWebhooks(
  source: { id: string; config: unknown },
  clientFor: (sourceId: string) => Promise<ZendeskClient> = zendeskClientForSource
): Promise<"removed" | "none" | "failed"> {
  const state = readZendeskWebhookState(source.config);
  const paths = [
    // The trigger first: it calls the tickets webhook, which Zendesk won't delete while a trigger uses it.
    state?.triggerId ? `/api/v2/triggers/${encodeURIComponent(state.triggerId)}` : null,
    state?.ticketsWebhookId ? `/api/v2/webhooks/${encodeURIComponent(state.ticketsWebhookId)}` : null,
    state?.articlesWebhookId ? `/api/v2/webhooks/${encodeURIComponent(state.articlesWebhookId)}` : null,
  ].filter((p): p is string => !!p);
  if (paths.length === 0) return "none";
  try {
    const client = await clientFor(source.id);
    let ok = true;
    for (const path of paths) {
      try {
        await client.delete(path);
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) continue;
        ok = false;
        console.warn("[Zendesk] Could not remove", path.split("/").slice(0, 4).join("/"), err instanceof Error ? err.message : err);
      }
    }
    return ok ? "removed" : "failed";
  } catch (err) {
    console.warn("[Zendesk] Webhook clean-up failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

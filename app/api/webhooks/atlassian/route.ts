/**
 * POST /api/webhooks/atlassian — Jira and Confluence webhook deliveries (CON-05, CON-06, CON-19).
 *
 * Two kinds (modules/sources/connectors/atlassian-webhooks.ts):
 *  - Jira dynamic webhooks registered by the connector: `Authorization: JWT|Bearer <jwt>` signed
 *    HS256 with ATLASSIAN_CLIENT_SECRET. `matchedWebhookIds` + the site in the payload select the
 *    sources (Source.config.jiraWebhookIds / cloudId / siteUrl); webhook ids are per site, so a
 *    delivery that does not name its site is only applied when exactly one source matches.
 *  - Webhooks an admin added by hand, at `?source=<sourceId>`: `X-Hub-Signature: sha256=<hmac>` with
 *    ATLASSIAN_WEBHOOK_SECRET or the source's own encrypted config.webhookSecret.
 * Nothing in the body is trusted before a signature matches. Deleted Jira issues are removed at
 * once; every other change queues a hinted, debounced `source.sync` (the connector re-reads it).
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import {
  verifyAtlassianSignature,
  verifyAtlassianWebhookJwt,
  planJiraEvent,
  planConfluenceEvent,
  mergeJiraHints,
  mergeConfluenceHints,
  payloadSite,
  siteMatches,
  type AtlassianWebhookPayload,
} from "@/modules/sources/connectors/atlassian-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Target = { id: string; workspaceId: string; type: string; config: unknown };

function sourceSecret(config: unknown): string | null {
  const enc = (config as { webhookSecret?: unknown } | null)?.webhookSecret;
  if (typeof enc !== "string") return null;
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    let payload: AtlassianWebhookPayload;
    try {
      payload = JSON.parse(raw) as AtlassianWebhookPayload;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    let targets: Target[] = [];
    const sourceParam = request.nextUrl.searchParams.get("source");
    if (sourceParam) {
      // Manually configured webhook: HMAC with the shared or per-source secret.
      const appSecret = process.env.ATLASSIAN_WEBHOOK_SECRET?.trim() || null;
      const source = UUID_RE.test(sourceParam)
        ? await prisma.source.findFirst({
            where: { id: sourceParam, type: { in: ["jira", "confluence"] } },
            select: { id: true, workspaceId: true, type: true, config: true },
          })
        : null;
      const ownSecret = source ? sourceSecret(source.config) : null;
      if (!appSecret && !ownSecret) return errorResponse("Atlassian webhooks are not configured", 503);
      const signature = request.headers.get("x-hub-signature");
      const ok = Boolean(source) && (verifyAtlassianSignature(raw, signature, appSecret) || verifyAtlassianSignature(raw, signature, ownSecret));
      if (!ok || !source) return errorResponse("Invalid signature", 401);
      targets = [source];
    } else {
      // Jira dynamic webhook: JWT signed with the OAuth app's client secret.
      const clientSecret = process.env.ATLASSIAN_CLIENT_SECRET?.trim();
      if (!clientSecret) return errorResponse("Atlassian webhooks are not configured", 503);
      const claims = await verifyAtlassianWebhookJwt(request.headers.get("authorization"), clientSecret);
      if (!claims) return errorResponse("Invalid signature", 401);
      const ids = (payload.matchedWebhookIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 20);
      if (ids.length === 0) return successResponse({ status: "ignored", reason: "no matching webhook" });
      const candidates = await prisma.source.findMany({
        where: { type: "jira", OR: ids.map(id => ({ config: { path: ["jiraWebhookIds"], array_contains: [id] } })) },
        select: { id: true, workspaceId: true, type: true, config: true },
      });
      // Webhook ids are numbered per site: use the site in the payload to pick the right sources.
      const site = payloadSite(payload);
      const bySite = candidates.filter(s => siteMatches(s.config, site));
      targets = site.cloudId || site.host ? bySite : candidates.length === 1 ? candidates : [];
    }

    let deleted = 0;
    let queued = 0;
    for (const source of targets) {
      if (source.type === "jira") {
        const plan = planJiraEvent(payload);
        if (!plan) continue;
        if (plan.deleteExternalIds.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: plan.deleteExternalIds });
        if (plan.hint) {
          const job = await enqueueHintedSync(source, plan.hint, mergeJiraHints);
          if (!job.deduped || job.merged) queued++;
        }
      } else {
        const hint = planConfluenceEvent(payload);
        if (!hint) continue;
        const job = await enqueueHintedSync(source, hint, mergeConfluenceHints);
        if (!job.deduped || job.merged) queued++;
      }
    }
    return successResponse({ status: "ok", sources: targets.length, deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/atlassian error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}

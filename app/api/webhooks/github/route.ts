/**
 * POST /api/webhooks/github — GitHub webhook deliveries (CON-05, CON-06).
 *
 * Two ways in:
 *  - /api/webhooks/github?sid=<sourceId>: a repository or organization webhook for one Noviant source,
 *    signed with that source's secret (Source.config.webhookSecret; see /api/sources/github/webhook).
 *  - /api/webhooks/github (no sid): a GitHub App or shared webhook signed with GITHUB_WEBHOOK_SECRET;
 *    every GitHub source that covers the repository is updated.
 * The signature (X-Hub-Signature-256) is checked before anything else. Deletions (issue deleted,
 * release deleted, docs file removed, repository deleted) are applied here at once; everything else
 * queues a hinted, debounced `source.sync`. Responds quickly; no GitHub API calls happen here.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import {
  verifyGitHubSignature,
  planGitHubEvent,
  sourceCoversRepo,
  mergeGitHubHints,
} from "@/modules/sources/connectors/github-webhooks";
import { repoPrefix } from "@/modules/sources/connectors/github-content";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GitHub caps payloads at 25 MB; anything we act on is far smaller. */
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TargetSource {
  id: string;
  workspaceId: string;
  config: unknown;
}

function sourceSecret(config: unknown): string | null {
  const enc = (config as { webhookSecret?: unknown } | null)?.webhookSecret;
  if (typeof enc !== "string") return null;
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}

async function sourcesForRepo(repoId: number, fullName: string): Promise<TargetSource[]> {
  // Sources that already synced the repository, plus sources that selected it by name.
  const byCursor = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM sources WHERE type = 'github' AND sync_cursor -> 'repos' ? ${String(repoId)}`;
  const candidates = await prisma.source.findMany({
    where: { type: "github", OR: [{ id: { in: byCursor.map(r => r.id) } }, { config: { path: ["selectedRepos"], array_contains: [fullName] } }] },
    select: { id: true, workspaceId: true, config: true },
  });
  return candidates.filter(s => sourceCoversRepo(s.config, fullName));
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const signature = request.headers.get("x-hub-signature-256");
    const event = request.headers.get("x-github-event") ?? "";
    const sid = request.nextUrl.searchParams.get("sid");

    // ── Authenticate the delivery ──
    let targets: TargetSource[] | null = null;
    let sharedSecret = false;
    if (sid) {
      const source = UUID_RE.test(sid)
        ? await prisma.source.findFirst({ where: { id: sid, type: "github" }, select: { id: true, workspaceId: true, config: true } })
        : null;
      // Same answer for an unknown source and a bad signature: nothing to learn by probing.
      if (!source || !verifyGitHubSignature(raw, signature, sourceSecret(source.config))) return errorResponse("Invalid signature", 401);
      targets = [source];
    } else {
      const secret = process.env.GITHUB_WEBHOOK_SECRET?.trim();
      if (!secret) return errorResponse("GitHub webhooks are not configured", 503);
      if (!verifyGitHubSignature(raw, signature, secret)) return errorResponse("Invalid signature", 401);
      sharedSecret = true;
    }

    if (event === "ping") return successResponse({ status: "pong" });

    let payload: Parameters<typeof planGitHubEvent>[1];
    try {
      payload = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    const plan = planGitHubEvent(event, payload);
    if (!plan) return successResponse({ status: "ignored", event });

    if (sharedSecret) targets = await sourcesForRepo(plan.repoId, plan.fullName);
    targets = (targets ?? []).filter(s => sourceCoversRepo(s.config, plan.fullName));

    let deleted = 0;
    let queued = 0;
    for (const source of targets) {
      if (plan.deleteRepo) {
        const docs = await prisma.document.findMany({
          where: { sourceId: source.id, externalId: { startsWith: repoPrefix(plan.repoId) } },
          select: { externalId: true },
        });
        deleted += await deleteDocuments({ sourceId: source.id, externalIds: docs.map(d => d.externalId) });
      }
      if (plan.deleteExternalIds.length) {
        deleted += await deleteDocuments({ sourceId: source.id, externalIds: plan.deleteExternalIds });
      }
      if (plan.hint) {
        const job = await enqueueHintedSync(source, plan.hint, mergeGitHubHints);
        if (!job.deduped || job.merged) queued++;
      }
    }
    return successResponse({ status: "ok", event, sources: targets.length, deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/github error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * Webhook settings of one GitHub source (CON-05).
 *
 * GET  /api/sources/github/webhook?sourceId=…  → the payload URL, secret and events to enter in GitHub
 *      (repository or organization → Settings → Webhooks → Add webhook, content type application/json),
 *      plus which repositories already have a webhook Noviant created itself.
 * POST /api/sources/github/webhook?sourceId=…  body { "action": "rotate" } → new secret. Webhooks Noviant
 *      created are updated on the next sync (queued now); webhooks added by hand must be edited.
 *
 * Only someone who may manage the source (its owner or a source admin, with sources:write).
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { GITHUB_WEBHOOK_EVENTS, githubWebhookUrl, newWebhookSecret } from "@/modules/sources/connectors/github-webhooks";
import { canManageRepoHooks } from "@/modules/sources/connectors/github-client";
import { readGitHubCursor } from "@/modules/sources/connectors/github";

export const dynamic = "force-dynamic";

async function loadManagedSource(request: NextRequest) {
  const user = await requirePermission(Permissions.SOURCES_WRITE);
  const sourceId = request.nextUrl.searchParams.get("sourceId") ?? "";
  const access = await getSourceForUser(user, sourceId);
  if (!access || (!access.canRead && !access.canManage) || access.source.type !== "github") {
    return { error: errorResponse("Source not found", 404) } as const;
  }
  if (!access.canManage) return { error: errorResponse("Only the person who connected this source or a source admin can see its webhook settings", 403) } as const;
  return { user, source: access.source } as const;
}

function authError(error: unknown) {
  if (error instanceof Error && error.message.startsWith("Forbidden")) return errorResponse("Forbidden", 403);
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const loaded = await loadManagedSource(request);
    if ("error" in loaded) return loaded.error;
    const { user, source } = loaded;
    const config = (source.config ?? {}) as Record<string, unknown>;
    if (typeof config.webhookSecret !== "string") {
      return errorResponse("This source has no webhook secret yet. Rotate it to create one.", 409);
    }
    const cursor = readGitHubCursor(source.syncCursor);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.webhook_secret_view",
      targetType: "source",
      targetId: source.id,
      details: `Viewed the GitHub webhook settings of ${source.name}`,
      request,
    });
    return successResponse({
      url: githubWebhookUrl(source.id),
      secret: decrypt(config.webhookSecret),
      contentType: "application/json",
      events: GITHUB_WEBHOOK_EVENTS,
      automatic: canManageRepoHooks(Array.isArray(config.scopes) ? (config.scopes as string[]) : []) && config.autoWebhooks !== false,
      repos: Object.values(cursor.repos).map(r => ({ fullName: r.fullName, hookId: r.hookId ?? null, hookError: r.hookError ?? null })),
    });
  } catch (error) {
    const denied = authError(error);
    if (denied) return denied;
    console.error("GET /api/sources/github/webhook error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const loaded = await loadManagedSource(request);
    if ("error" in loaded) return loaded.error;
    const { user, source } = loaded;
    const body = (await request.json().catch(() => null)) as { action?: string } | null;
    if (body?.action !== "rotate") return errorResponse('Unsupported action (use { "action": "rotate" })', 400);

    const config = (source.config ?? {}) as Record<string, unknown>;
    const cursor = readGitHubCursor(source.syncCursor);
    // Let the next sync find its webhooks again and update them with the new secret.
    for (const r of Object.values(cursor.repos)) {
      delete r.hookId;
      delete r.hookCheckedAt;
    }
    await prisma.source.update({
      where: { id: source.id },
      data: { config: { ...config, webhookSecret: encrypt(newWebhookSecret()) }, syncCursor: cursor as object },
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.webhook_secret_rotate",
      targetType: "source",
      targetId: source.id,
      details: `Rotated the GitHub webhook secret of ${source.name}`,
      request,
    });
    await enqueueSourceSync(source, "manual");
    return successResponse({ rotated: true, url: githubWebhookUrl(source.id) });
  } catch (error) {
    const denied = authError(error);
    if (denied) return denied;
    console.error("POST /api/sources/github/webhook error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}

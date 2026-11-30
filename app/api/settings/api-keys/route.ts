import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { successResponse, errorResponse } from "@/lib/api-response";
import { API_KEY_SCOPES, generateApiKey, keyScopes } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * API keys for the public API (/api/v1, ENT-11). Listing, creating and revoking all need
 * `apikeys:manage`. The raw key is returned once, on creation; only its sha256 is stored.
 */

const MAX_ACTIVE_KEYS = 25;

const createSchema = z.object({
  name: z.string().trim().min(1, "Give the key a name").max(100),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1, "Pick at least one scope").max(API_KEY_SCOPES.length),
  /** Days until the key stops working; null = never. */
  expiresInDays: z.union([z.number().int().min(1).max(730), z.null()]).optional().default(90),
});

function authError(error: unknown, action: string) {
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
    return errorResponse("Unauthorized", 401);
  }
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
    return errorResponse(`Only members who can manage API keys can ${action} them.`, 403);
  }
  return null;
}

type KeyRow = Awaited<ReturnType<typeof prisma.apiKey.findMany>>[number];

function present(key: KeyRow, now = new Date()) {
  const status = key.revokedAt ? "revoked" : key.expiresAt && key.expiresAt <= now ? "expired" : !key.keyPrefix ? "legacy" : "active";
  return {
    id: key.id,
    name: key.name,
    prefix: key.keyPrefix ?? key.hint,
    scopes: keyScopes(key),
    status,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
  };
}

export async function GET() {
  try {
    const user = await requirePermission(Permissions.APIKEYS_MANAGE);
    const keys = await prisma.apiKey.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" },
    });
    return successResponse({ apiKeys: keys.map((k) => present(k)), scopes: API_KEY_SCOPES });
  } catch (error) {
    const denied = authError(error, "view");
    if (denied) return denied;
    console.error("GET api keys error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal server error", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.APIKEYS_MANAGE);
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    const { name, scopes, expiresInDays } = parsed.data;

    const active = await prisma.apiKey.count({
      where: { workspaceId: user.workspaceId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (active >= MAX_ACTIVE_KEYS) return errorResponse(`A workspace can have at most ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`, 400);

    const { rawKey, keyHash, keyPrefix } = generateApiKey();
    const uniqueScopes = [...new Set(scopes)];
    const apiKey = await prisma.apiKey.create({
      data: {
        workspaceId: user.workspaceId,
        name,
        keyHash,
        hint: `${keyPrefix}…`,
        keyPrefix,
        scopes: uniqueScopes,
        createdById: user.id,
        expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null,
      },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "apikey.create",
      targetType: "api_key",
      targetId: apiKey.id,
      details: JSON.stringify({ name, scopes: uniqueScopes, expires: apiKey.expiresAt?.toISOString().slice(0, 10) ?? "never" }),
      request,
    });

    // The raw key is returned only here, once.
    return successResponse({ apiKey: present(apiKey), rawKey }, 201);
  } catch (error) {
    const denied = authError(error, "create");
    if (denied) return denied;
    console.error("POST api keys error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal server error", 500);
  }
}

/** DELETE /api/settings/api-keys?id=…: revoke (the row stays for the audit trail). */
export async function DELETE(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.APIKEYS_MANAGE);
    const id = new URL(request.url).searchParams.get("id");
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return errorResponse("Missing or invalid id", 400);

    const key = await prisma.apiKey.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!key) return errorResponse("API key not found.", 404);
    if (key.revokedAt) return errorResponse("This key is already revoked.", 409);

    await prisma.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "apikey.revoke",
      targetType: "api_key",
      targetId: key.id,
      details: JSON.stringify({ name: key.name }),
      request,
    });
    return successResponse({ success: true });
  } catch (error) {
    const denied = authError(error, "revoke");
    if (denied) return denied;
    console.error("DELETE api keys error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal server error", 500);
  }
}

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { writeAuditLog } from "@/app/api/workspace/members/helpers";
import { successResponse, errorResponse } from "@/lib/api-response";
import crypto from "crypto";
import bcrypt from "bcryptjs";

export const dynamic = "force-dynamic";

// Note: nothing checks these keys yet, so they cannot be used to call Corely.
// Scopes are not returned because no permissions are enforced on keys.
// Creating and revoking keys needs teams:manage (the workspace admin permission).

function forbidden(error: unknown) {
  return error instanceof Error && error.message === "Forbidden: Insufficient permissions";
}
export async function GET() {
  try {
    const { workspace } = await auth();
    
    const apiKeys = await prisma.apiKey.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { createdAt: "desc" },
    });

    const formattedKeys = apiKeys.map(key => ({
      id: key.id,
      name: key.name,
      prefix: key.hint,
      createdAt: new Date(key.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      lastUsed: key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null,
    }));

    return successResponse({ apiKeys: formattedKeys });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET api keys error:", error);
    return errorResponse("Internal server error", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspace = { id: user.workspaceId };
    const body = await request.json().catch(() => ({}));
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 100) : "API Key";

    const rawKey = `crl_live_${crypto.randomBytes(32).toString("hex")}`;
    const prefix = rawKey.slice(0, 16) + "...";
    
    // Hash the key for secure storage
    const keyHash = await bcrypt.hash(rawKey, 10);

    const apiKey = await prisma.apiKey.create({
      data: {
        workspaceId: workspace.id,
        name: name,
        keyHash: keyHash,
        hint: prefix,
      },
    });

    await writeAuditLog(workspace.id, user.id, "api_key_created", { keyId: apiKey.id, name: apiKey.name });

    return successResponse({
      apiKey: {
        id: apiKey.id,
        name: apiKey.name,
        prefix: apiKey.hint,
        createdAt: new Date(apiKey.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        lastUsed: null,
      },
      rawKey: rawKey, // Only returned once!
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    if (forbidden(error)) return errorResponse("Only workspace admins can create API keys.", 403);
    console.error("POST api keys error:", error);
    return errorResponse("Internal server error", 500);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspace = { id: user.workspaceId };
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    if (!id) return errorResponse("Missing ID", 400);

    const { count } = await prisma.apiKey.deleteMany({
      where: {
        id: id,
        workspaceId: workspace.id,
      },
    });
    if (count === 0) return errorResponse("API key not found. It may already be revoked.", 404);

    await writeAuditLog(workspace.id, user.id, "api_key_revoked", { keyId: id });

    return successResponse({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    if (forbidden(error)) return errorResponse("Only workspace admins can revoke API keys.", 403);
    console.error("DELETE api keys error:", error);
    return errorResponse("Internal server error", 500);
  }
}

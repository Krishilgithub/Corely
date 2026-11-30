import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { publicSourceConfig } from "../../public-config";

export const dynamic = "force-dynamic";

/** Source types that run on the connecting user's Google OAuth grant. */
const GOOGLE_TYPES = new Set(["google_drive", "gmail", "google_calendar"]);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    // Making a copy creates a new source, so it needs write access.
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { sourceId } = await params;

    // Only sources the caller may read can be copied. The copy carries settings; tokens only as below.
    const access = await getSourceForUser(user, sourceId);
    if (!access || !access.canRead) {
      return errorResponse("Source not found", 404);
    }
    const existingSource = access.source;

    // Google sources (the "add another Drive folder" flow) need the Google grant to list folders and
    // sync. The copy reuses the encrypted tokens only when the caller connected the original: a source
    // runs with its owner's Google account, so anyone else would get a source that reads someone
    // else's Drive with folders of their choosing. Everyone else connects Google themselves.
    const google = GOOGLE_TYPES.has(existingSource.type);
    if (google && existingSource.userId !== user.id) {
      return errorResponse(
        "Only the person who connected this Google account can add another connection from it. Connect Google with your own account instead.",
        403
      );
    }
    if (google && !existingSource.refreshToken && !existingSource.accessToken) {
      return errorResponse("This Google connection has no saved sign-in. Reconnect it first, then add another folder.", 409);
    }

    // A copy is one more connected source on the plan.
    await assertWithinLimit(user.workspaceId, "sources");

    // Settings only: secrets (webhook secrets, channel tokens) are never copied, and the folder
    // choice is dropped so the copy asks for its own folders.
    const newConfig = publicSourceConfig(existingSource.config);
    for (const key of ["folderId", "folderName", "folderIds", "folderNames"]) delete newConfig[key];

    const newSource = await prisma.source.create({
      data: {
        workspaceId: user.workspaceId,
        userId: user.id,
        type: existingSource.type,
        name: `${existingSource.name} (Copy)`,
        status: "idle",
        config: newConfig as Prisma.InputJsonObject,
        // Encrypted as stored (lib/crypto); only for the owner's own Google grant (checked above).
        ...(google
          ? { accessToken: existingSource.accessToken, refreshToken: existingSource.refreshToken, tokenExpiry: existingSource.tokenExpiry }
          : {}),
      },
      select: { id: true, name: true, type: true, status: true, config: true, createdAt: true, updatedAt: true },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.duplicate",
      targetType: "source",
      targetId: newSource.id,
      details: JSON.stringify({ name: newSource.name, fromSourceId: existingSource.id, sharesGoogleGrant: google }),
      request,
    });
    return successResponse({ ...newSource, config: publicSourceConfig(newSource.config) });
  } catch (error) {
    if (error instanceof LimitExceededError) return errorResponse(error.message, 402);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/sources/[sourceId]/duplicate error:", error);
    return errorResponse("Failed to duplicate source", 500);
  }
}

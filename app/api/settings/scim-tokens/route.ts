import { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { sha256 } from "@/lib/rate-limit";
import { appUrl } from "@/lib/app-url";
import { identityError, requireIdentityAdmin } from "../sso/shared";

export const dynamic = "force-dynamic";

const schema = z.object({ name: z.string().trim().min(1, "Name the token, e.g. Okta").max(100) });

/**
 * POST /api/settings/scim-tokens { name } — creates a SCIM bearer token for the identity
 * provider's provisioning settings. The token is shown once; only its sha256 is stored.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireIdentityAdmin();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const active = await prisma.scimToken.count({ where: { workspaceId: user.workspaceId, revokedAt: null } });
    if (active >= 5) return errorResponse("Revoke an old SCIM token first (at most 5 active).", 409);

    const token = `scim_${randomBytes(32).toString("base64url")}`;
    const row = await prisma.scimToken.create({ data: { workspaceId: user.workspaceId, name: parsed.data.name, tokenHash: sha256(token) } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "scim.token_create",
      details: `Created the SCIM token "${row.name}"`,
      targetType: "scim_token",
      targetId: row.id,
      request,
    });
    return successResponse(
      { token, scimBaseUrl: appUrl("/api/scim/v2"), scimToken: { id: row.id, name: row.name, createdAt: row.createdAt.toISOString(), lastUsedAt: null } },
      201
    );
  } catch (error) {
    return identityError(error, "POST /api/settings/scim-tokens");
  }
}

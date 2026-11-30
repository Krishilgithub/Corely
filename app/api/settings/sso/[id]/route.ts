import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { isBreakGlassAdmin, publicConnection } from "@/lib/sso/connections";
import { discover, OidcError } from "@/lib/sso/oidc";
import { checkCertificate, missingForEnable, patchSchema } from "../validate";
import { identityError, requireIdentityAdmin } from "../shared";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/settings/sso/:id — edits a connection; enables / enforces it.
 * Enabling needs a complete configuration (OIDC: the discovery document must load) and turns the
 * workspace's other connections off. Enforcing needs it enabled, a verified domain, and the caller
 * to be a break-glass admin (so they can't lock themselves out).
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const existing = await prisma.ssoConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!existing) return errorResponse("SSO connection not found", 404);

    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const d = parsed.data;

    const data: Prisma.SsoConnectionUpdateInput = {};
    if (d.name !== undefined) data.name = d.name;
    if (d.jitProvisioning !== undefined) data.jitProvisioning = d.jitProvisioning;
    if (d.defaultRoleId !== undefined) {
      if (d.defaultRoleId) {
        const role = await prisma.workspaceRole.findFirst({ where: { id: d.defaultRoleId, workspaceId: user.workspaceId } });
        if (!role) return errorResponse("That role isn't in this workspace.", 400);
      }
      data.defaultRoleId = d.defaultRoleId;
    }
    if (existing.type === "oidc") {
      if (d.issuer !== undefined) data.issuer = d.issuer.replace(/\/+$/, "");
      if (d.clientId !== undefined) data.clientId = d.clientId;
      if (d.clientSecret) data.clientSecretEnc = encrypt(d.clientSecret);
    } else {
      if (d.samlEntityId !== undefined) data.samlEntityId = d.samlEntityId;
      if (d.samlSsoUrl !== undefined) data.samlSsoUrl = d.samlSsoUrl;
      if (d.samlCertificate) {
        const cert = checkCertificate(d.samlCertificate);
        if ("error" in cert) return errorResponse(cert.error, 400);
        data.samlCertificate = cert.pem;
      }
    }

    const merged = {
      ...existing,
      issuer: (data.issuer as string | undefined) ?? existing.issuer,
      clientId: (data.clientId as string | undefined) ?? existing.clientId,
      clientSecretEnc: (data.clientSecretEnc as string | undefined) ?? existing.clientSecretEnc,
      samlEntityId: (data.samlEntityId as string | undefined) ?? existing.samlEntityId,
      samlSsoUrl: (data.samlSsoUrl as string | undefined) ?? existing.samlSsoUrl,
      samlCertificate: (data.samlCertificate as string | undefined) ?? existing.samlCertificate,
    };
    const willBeEnabled = d.enabled ?? existing.enabled;
    const willEnforce = willBeEnabled ? d.enforce ?? existing.enforce : false;

    if (willBeEnabled) {
      const missing = missingForEnable(merged);
      if (missing) return errorResponse(missing, 400);
      if (merged.type === "oidc" && (!existing.enabled || data.issuer !== undefined)) {
        try {
          await discover(merged.issuer!, { fresh: true });
        } catch (err) {
          return errorResponse(err instanceof OidcError ? err.message : "Couldn't load the issuer's discovery document.", 400);
        }
      }
    }
    if (willEnforce && !existing.enforce) {
      const verified = await prisma.verifiedDomain.count({ where: { workspaceId: user.workspaceId, verifiedAt: { not: null } } });
      if (verified === 0) return errorResponse("Verify at least one email domain before enforcing SSO.", 400);
      if (!(await isBreakGlassAdmin(user.id, user.workspaceId))) {
        return errorResponse("Only an admin with every permission can enforce SSO (they keep password access as the break-glass account).", 403);
      }
    }
    if (d.enabled !== undefined) data.enabled = d.enabled;
    data.enforce = willEnforce;

    const updated = await prisma.$transaction(async (tx) => {
      if (willBeEnabled && !existing.enabled) {
        await tx.ssoConnection.updateMany({ where: { workspaceId: user.workspaceId, NOT: { id } }, data: { enabled: false, enforce: false } });
      }
      return tx.ssoConnection.update({ where: { id }, data });
    });

    const changes = Object.keys(d).filter((k) => k !== "clientSecret" && k !== "samlCertificate");
    if (d.clientSecret) changes.push("clientSecret (changed)");
    if (d.samlCertificate) changes.push("samlCertificate (changed)");
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: d.enabled !== undefined && d.enabled !== existing.enabled ? (d.enabled ? "sso.enable" : "sso.disable") : willEnforce !== existing.enforce ? (willEnforce ? "sso.enforce" : "sso.unenforce") : "sso.update",
      details: `Updated the SSO connection "${updated.name}": ${changes.join(", ") || "no changes"}`,
      targetType: "sso_connection",
      targetId: id,
      metadata: { fields: changes, enabled: updated.enabled, enforce: updated.enforce },
      request,
    });
    return successResponse({ connection: publicConnection(updated) });
  } catch (error) {
    return identityError(error, "PATCH /api/settings/sso/[id]");
  }
}

/** DELETE /api/settings/sso/:id — removes a connection (people fall back to password sign-in). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const existing = await prisma.ssoConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!existing) return errorResponse("SSO connection not found", 404);
    await prisma.ssoConnection.delete({ where: { id } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "sso.delete",
      details: `Deleted the SSO connection "${existing.name}"`,
      targetType: "sso_connection",
      targetId: id,
      request,
    });
    return successResponse({ deleted: true });
  } catch (error) {
    return identityError(error, "DELETE /api/settings/sso/[id]");
  }
}

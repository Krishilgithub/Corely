import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { publicConnection } from "@/lib/sso/connections";
import { txtRecordValue } from "@/lib/sso/domains";
import { workspaceRequiresMfa } from "@/lib/mfa";
import { appUrl } from "@/lib/app-url";
import { checkCertificate, createSchema } from "./validate";
import { identityError, requireIdentityAdmin } from "./shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/sso — everything the Single sign-on tab shows: connections (no secrets),
 * domains with their DNS records, SCIM tokens (names and dates only), roles for "default role",
 * and the SCIM base URL. Needs settings:manage.
 */
export async function GET() {
  try {
    const user = await requireIdentityAdmin();
    const workspaceId = user.workspaceId;
    const [connections, domains, tokens, roles, workspace] = await Promise.all([
      prisma.ssoConnection.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } }),
      prisma.verifiedDomain.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } }),
      prisma.scimToken.findMany({ where: { workspaceId, revokedAt: null }, orderBy: { createdAt: "desc" } }),
      prisma.workspaceRole.findMany({ where: { workspaceId }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
      prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { settings: true } }),
    ]);
    return successResponse({
      connections: connections.map(publicConnection),
      domains: domains.map((d) => ({
        id: d.id,
        domain: d.domain,
        verifiedAt: d.verifiedAt?.toISOString() ?? null,
        txtName: d.domain,
        txtValue: txtRecordValue(d.verificationToken),
        createdAt: d.createdAt.toISOString(),
      })),
      scimTokens: tokens.map((t) => ({ id: t.id, name: t.name, createdAt: t.createdAt.toISOString(), lastUsedAt: t.lastUsedAt?.toISOString() ?? null })),
      scimBaseUrl: appUrl("/api/scim/v2"),
      roles,
      requireMfa: workspaceRequiresMfa(workspace.settings),
    });
  } catch (error) {
    return identityError(error, "GET /api/settings/sso");
  }
}

/** POST /api/settings/sso { type, name, …fields } — adds a connection (disabled until tested and enabled). */
export async function POST(request: NextRequest) {
  try {
    const user = await requireIdentityAdmin();
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const d = parsed.data;

    const count = await prisma.ssoConnection.count({ where: { workspaceId: user.workspaceId } });
    if (count >= 5) return errorResponse("A workspace can have at most 5 SSO connections.", 409);

    let samlCertificate: string | null = null;
    if (d.type === "saml" && d.samlCertificate) {
      const cert = checkCertificate(d.samlCertificate);
      if ("error" in cert) return errorResponse(cert.error, 400);
      samlCertificate = cert.pem;
    }
    if (d.defaultRoleId) {
      const role = await prisma.workspaceRole.findFirst({ where: { id: d.defaultRoleId, workspaceId: user.workspaceId } });
      if (!role) return errorResponse("That role isn't in this workspace.", 400);
    }

    const connection = await prisma.ssoConnection.create({
      data: {
        workspaceId: user.workspaceId,
        type: d.type,
        name: d.name,
        enabled: false,
        enforce: false,
        jitProvisioning: d.jitProvisioning ?? true,
        defaultRoleId: d.defaultRoleId ?? null,
        issuer: d.type === "oidc" ? d.issuer?.replace(/\/+$/, "") ?? null : null,
        clientId: d.type === "oidc" ? d.clientId ?? null : null,
        clientSecretEnc: d.type === "oidc" && d.clientSecret ? encrypt(d.clientSecret) : null,
        samlEntityId: d.type === "saml" ? d.samlEntityId ?? null : null,
        samlSsoUrl: d.type === "saml" ? d.samlSsoUrl ?? null : null,
        samlCertificate,
      },
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "sso.create",
      details: `Added the ${d.type.toUpperCase()} SSO connection "${d.name}"`,
      targetType: "sso_connection",
      targetId: connection.id,
      request,
    });
    return successResponse({ connection: publicConnection(connection) }, 201);
  } catch (error) {
    return identityError(error, "POST /api/settings/sso");
  }
}

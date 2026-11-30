/**
 * The last step of every SSO sign-in (OIDC callback and SAML ACS): provision, start the session,
 * audit, and say where to send the browser. Also the "Test connection" outcome for admins.
 */
import type { SsoConnection } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { LimitExceededError } from "@/lib/billing/limits";
import { safeNextPath } from "@/lib/safe-next";
import { beginSignIn } from "@/lib/session";
import { provisionSsoUser, SsoProvisionError, type SsoIdentity } from "./provision";
import { emailAllowedForConnection } from "./connections";

/** Error codes shown by /login/sso (see app/login/sso/page.tsx). */
export type SsoErrorCode =
  | "not_found"
  | "disabled"
  | "idp_error"
  | "invalid_response"
  | "state"
  | "config"
  | "domain_not_verified"
  | "not_member"
  | "deactivated"
  | "plan_limit";

export function loginErrorPath(code: SsoErrorCode): string {
  return `/login/sso?error=${code}`;
}

export function testResultPath(result: { ok: boolean; reason?: string; email?: string }): string {
  const p = new URLSearchParams({ sso_test: result.ok ? "ok" : "failed" });
  if (result.reason) p.set("reason", result.reason.slice(0, 200));
  if (result.email) p.set("who", result.email);
  return `/dashboard/settings/sso?${p.toString()}`;
}

/** Audit a failed SSO sign-in against the connection's workspace (no assertion contents). */
export async function auditSsoFailure(connection: Pick<SsoConnection, "id" | "workspaceId" | "type">, reason: string, request: Request) {
  await logAudit({
    workspaceId: connection.workspaceId,
    action: "auth.sso_login_failed",
    details: `SSO (${connection.type}) sign-in failed: ${reason.slice(0, 300)}`,
    targetType: "sso_connection",
    targetId: connection.id,
    request,
  });
}

/**
 * Signs the identity in to the connection's workspace (or, in test mode, only reports what would
 * happen). Returns the same-site path to redirect to.
 */
export async function completeSsoSignIn(
  connection: SsoConnection,
  identity: SsoIdentity,
  request: Request,
  options: { next: string | null; test: boolean }
): Promise<string> {
  if (options.test) {
    const allowed = await emailAllowedForConnection(identity.email, connection);
    await logAudit({
      workspaceId: connection.workspaceId,
      action: "sso.test",
      details: `Tested the ${connection.type.toUpperCase()} connection "${connection.name}": ${allowed ? "signed in" : "email domain not verified"}`,
      targetType: "sso_connection",
      targetId: connection.id,
      request,
    });
    return testResultPath(
      allowed
        ? { ok: true, email: identity.email }
        : { ok: false, email: identity.email, reason: "The IdP signed you in, but that email's domain isn't verified for this workspace yet." }
    );
  }

  try {
    const { userId, created, joined } = await provisionSsoUser(connection, identity);
    const [user, workspace] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, mfaEnabledAt: true } }),
      prisma.workspace.findUniqueOrThrow({ where: { id: connection.workspaceId }, select: { id: true, settings: true } }),
    ]);
    await beginSignIn(user, workspace, request.headers, { method: "sso" });
    await logAudit({
      workspaceId: connection.workspaceId,
      userId,
      action: "auth.sso_login",
      details: `Signed in with SSO (${connection.type})${created ? ", account created" : joined ? ", joined the workspace" : ""}`,
      targetType: "sso_connection",
      targetId: connection.id,
      metadata: { created, joined },
      request,
    });
    if (created || joined) {
      await logAudit({
        workspaceId: connection.workspaceId,
        userId,
        action: "member.jit_provision",
        details: `${identity.email} was added by just-in-time SSO provisioning`,
        targetType: "user",
        targetId: userId,
        request,
      });
    }
    return safeNextPath(options.next) ?? "/dashboard";
  } catch (err) {
    if (err instanceof SsoProvisionError) {
      await auditSsoFailure(connection, `${err.code}`, request);
      return loginErrorPath(err.code);
    }
    if (err instanceof LimitExceededError) {
      await auditSsoFailure(connection, "plan seat limit", request);
      return loginErrorPath("plan_limit");
    }
    throw err;
  }
}

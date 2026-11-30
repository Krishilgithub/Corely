import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { hasPermission, Permissions } from "@/lib/rbac";
import { safeNextPath } from "@/lib/safe-next";
import { clientIp, rateLimit, sha256 } from "@/lib/rate-limit";
import { connectionForEmail, serviceProviderUrls } from "@/lib/sso/connections";
import { saveSsoFlow } from "@/lib/sso/flow";
import { buildAuthorizeUrl, discover, randomToken } from "@/lib/sso/oidc";
import { samlAuthorizeUrl } from "@/lib/sso/saml";
import { loginErrorPath, testResultPath } from "@/lib/sso/complete";

export const dynamic = "force-dynamic";

function redirect(path: string) {
  // Relative Location: lands on whichever host served the request, without trusting Host headers.
  return new NextResponse(null, { status: 307, headers: { Location: path } });
}

/**
 * GET /api/auth/sso/start?email=<work email> | ?connection=<id>  [&next=/dashboard/…] [&test=1]
 * Public on purpose: it starts a sign-in. Sends the browser to the workspace's identity provider
 * (OIDC authorization code + PKCE, or a SAML AuthnRequest).
 * `test=1` lets a signed-in admin try a connection that isn't enabled yet; the result goes back to
 * Settings → Single sign-on and nobody is signed in.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const next = safeNextPath(params.get("next"));
  const test = params.get("test") === "1";

  const limited = await rateLimit({ key: `sso:start:${clientIp(request.headers)}`, limit: 30, windowSec: 300 });
  if (!limited.success) return redirect(loginErrorPath("idp_error"));

  let connection = null;
  const connectionId = params.get("connection");
  const email = params.get("email");
  if (connectionId && /^[0-9a-f-]{36}$/i.test(connectionId)) {
    connection = await prisma.ssoConnection.findUnique({ where: { id: connectionId } });
  } else if (email && email.length <= 320) {
    connection = await connectionForEmail(email);
  }
  if (!connection) return redirect(loginErrorPath("not_found"));

  if (test) {
    // Only an admin of the connection's workspace may try a connection before it is enabled.
    try {
      const { user } = await auth();
      const admin = user.role === "admin" || hasPermission(user.workspaceRole?.permissions, Permissions.SETTINGS_MANAGE) || hasPermission(user.workspaceRole?.permissions, Permissions.TEAMS_MANAGE);
      if (user.workspaceId !== connection.workspaceId || !admin) return redirect(testResultPath({ ok: false, reason: "Only a workspace admin can test this connection." }));
    } catch {
      return redirect(`/login?next=${encodeURIComponent("/dashboard/settings/sso")}`);
    }
  } else if (!connection.enabled) {
    return redirect(loginErrorPath("disabled"));
  }

  const fail = (reason: string) => (test ? redirect(testResultPath({ ok: false, reason })) : redirect(loginErrorPath("config")));

  try {
    if (connection.type === "oidc") {
      if (!connection.issuer || !connection.clientId) return fail("The OIDC connection needs an issuer and a client ID.");
      const doc = await discover(connection.issuer);
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken(48);
      await saveSsoFlow({ stateHash: sha256(state), nonce, codeVerifier, connectionId: connection.id, next: test ? "__test__" : next });
      return redirect(
        buildAuthorizeUrl(doc, {
          clientId: connection.clientId,
          redirectUri: serviceProviderUrls(connection.id).oidcRedirectUri,
          state,
          nonce,
          codeVerifier,
          loginHint: email,
        })
      );
    }
    if (connection.type === "saml") {
      // RelayState carries only where to land (re-checked by safeNextPath on the way back).
      const relay = test ? "__test__" : next ?? "";
      return redirect(await samlAuthorizeUrl(connection, relay));
    }
    return fail("Unknown connection type.");
  } catch (err) {
    console.error("[sso] start failed:", (err as Error)?.message);
    return fail((err as Error)?.message || "The identity provider couldn't be reached.");
  }
}

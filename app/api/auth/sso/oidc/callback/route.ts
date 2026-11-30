import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { serviceProviderUrls } from "@/lib/sso/connections";
import { takeSsoFlow } from "@/lib/sso/flow";
import { discover, exchangeCode, OidcError, verifyIdTokenWithDiscovery } from "@/lib/sso/oidc";
import { auditSsoFailure, completeSsoSignIn, loginErrorPath, testResultPath } from "@/lib/sso/complete";

export const dynamic = "force-dynamic";

function redirect(path: string) {
  return new NextResponse(null, { status: 307, headers: { Location: path } });
}

/**
 * GET /api/auth/sso/oidc/callback?code=…&state=…
 * Public on purpose: the identity provider sends the browser here. Guarded by the single-use,
 * browser-bound flow cookie (state + PKCE verifier + nonce, lib/sso/flow.ts) and by full ID token
 * validation (lib/sso/oidc.ts) before anyone is signed in.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const flow = await takeSsoFlow(params.get("state"));
  if (!flow) return redirect(loginErrorPath("state"));
  const test = flow.next === "__test__";

  const connection = await prisma.ssoConnection.findUnique({ where: { id: flow.connectionId } });
  if (!connection || connection.type !== "oidc") return redirect(loginErrorPath("not_found"));
  if (!connection.enabled && !test) return redirect(loginErrorPath("disabled"));

  const fail = async (code: "idp_error" | "invalid_response" | "config", reason: string) => {
    await auditSsoFailure(connection, reason, request);
    return redirect(test ? testResultPath({ ok: false, reason }) : loginErrorPath(code));
  };

  const providerError = params.get("error");
  if (providerError) return fail("idp_error", `The identity provider returned "${providerError.slice(0, 60)}"`);
  const code = params.get("code");
  if (!code || !connection.issuer || !connection.clientId) return fail("config", "Missing code or connection settings");

  try {
    const doc = await discover(connection.issuer);
    let clientSecret: string | null = null;
    if (connection.clientSecretEnc) clientSecret = decrypt(connection.clientSecretEnc);
    const idToken = await exchangeCode(doc, {
      clientId: connection.clientId,
      clientSecret,
      redirectUri: serviceProviderUrls(connection.id).oidcRedirectUri,
      code,
      codeVerifier: flow.codeVerifier,
    });
    const identity = await verifyIdTokenWithDiscovery(idToken, doc, {
      issuer: doc.issuer,
      clientId: connection.clientId,
      nonce: flow.nonce,
    });
    const path = await completeSsoSignIn(connection, identity, request, { next: test ? null : flow.next, test });
    return redirect(path);
  } catch (err) {
    if (err instanceof OidcError) return fail("invalid_response", err.message);
    console.error("[sso] OIDC callback failed:", (err as Error)?.message);
    return fail("idp_error", "Unexpected error while finishing the sign-in");
  }
}

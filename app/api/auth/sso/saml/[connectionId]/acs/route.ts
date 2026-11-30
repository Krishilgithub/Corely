import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { SamlError, validateSamlResponse } from "@/lib/sso/saml";
import { auditSsoFailure, completeSsoSignIn, loginErrorPath, testResultPath } from "@/lib/sso/complete";

export const dynamic = "force-dynamic";

function redirect(path: string) {
  // 303: the browser follows a POST with a GET.
  return new NextResponse(null, { status: 303, headers: { Location: path } });
}

/**
 * POST /api/auth/sso/saml/:connectionId/acs  (form: SAMLResponse, RelayState)
 * Public on purpose: the SAML Assertion Consumer Service. Guarded by full SAML validation
 * (signature by the configured IdP certificate, issuer, audience, recipient, time window,
 * InResponseTo of a request we sent, replay; lib/sso/saml.ts) before anyone is signed in.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return redirect(loginErrorPath("not_found"));

  const limited = await rateLimit({ key: `sso:acs:${clientIp(request.headers)}`, limit: 60, windowSec: 300 });
  if (!limited.success) return redirect(loginErrorPath("idp_error"));

  const connection = await prisma.ssoConnection.findUnique({ where: { id: connectionId } });
  if (!connection || connection.type !== "saml") return redirect(loginErrorPath("not_found"));

  const form = await request.formData().catch(() => null);
  const samlResponse = form?.get("SAMLResponse");
  const relayState = form?.get("RelayState");
  const relay = typeof relayState === "string" ? relayState : "";
  const test = relay === "__test__";
  if (!connection.enabled && !test) return redirect(loginErrorPath("disabled"));
  if (typeof samlResponse !== "string" || !samlResponse || samlResponse.length > 512_000) {
    await auditSsoFailure(connection, "No SAMLResponse in the POST", request);
    return redirect(test ? testResultPath({ ok: false, reason: "No SAMLResponse was posted." }) : loginErrorPath("invalid_response"));
  }

  try {
    const identity = await validateSamlResponse(connection, samlResponse);
    return redirect(await completeSsoSignIn(connection, identity, request, { next: test ? null : relay || null, test }));
  } catch (err) {
    const reason = err instanceof SamlError ? err.message : "Unexpected error while finishing the sign-in";
    if (!(err instanceof SamlError)) console.error("[sso] SAML ACS failed:", (err as Error)?.message);
    await auditSsoFailure(connection, reason, request);
    return redirect(test ? testResultPath({ ok: false, reason }) : loginErrorPath("invalid_response"));
  }
}

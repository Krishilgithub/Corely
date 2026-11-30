import { NextRequest } from "next/server";
import { X509Certificate } from "node:crypto";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { fetchWithRetry } from "@/lib/retry";
import { discover, OidcError } from "@/lib/sso/oidc";
import { normalizeCertificates, samlFor } from "@/lib/sso/saml";
import { InMemoryCacheProvider } from "@node-saml/node-saml";
import { identityError, requireIdentityAdmin } from "../../shared";

export const dynamic = "force-dynamic";

type Check = { label: string; ok: boolean; detail?: string };

/**
 * POST /api/settings/sso/:id/test — checks a connection's configuration without signing anyone in:
 * OIDC: discovery document, issuer match, JWKS has signing keys, PKCE support.
 * SAML: certificate readable and in date, SSO URL https, an AuthnRequest can be built.
 * Returns the checks and the URL for a real test sign-in (Settings opens it; nobody is signed in).
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const c = await prisma.ssoConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!c) return errorResponse("SSO connection not found", 404);
    const checks: Check[] = [];

    if (c.type === "oidc") {
      checks.push({ label: "Client ID and secret saved", ok: Boolean(c.clientId && c.clientSecretEnc) });
      if (!c.issuer) {
        checks.push({ label: "Discovery document", ok: false, detail: "No issuer URL" });
      } else {
        try {
          const doc = await discover(c.issuer, { fresh: true });
          checks.push({ label: "Discovery document loads and names the issuer", ok: true, detail: doc.issuer });
          const pkce = !doc.code_challenge_methods_supported || doc.code_challenge_methods_supported.includes("S256");
          checks.push({ label: "Supports PKCE (S256)", ok: pkce });
          try {
            const res = await fetchWithRetry(doc.jwks_uri, { signal: AbortSignal.timeout(8000) }, { retries: 1, baseMs: 200 });
            const body = (await res.json().catch(() => null)) as { keys?: unknown[] } | null;
            const n = Array.isArray(body?.keys) ? body!.keys!.length : 0;
            checks.push({ label: "Signing keys (JWKS) published", ok: res.ok && n > 0, detail: `${n} key${n === 1 ? "" : "s"}` });
          } catch {
            checks.push({ label: "Signing keys (JWKS) published", ok: false, detail: "Couldn't fetch the JWKS" });
          }
        } catch (err) {
          checks.push({ label: "Discovery document", ok: false, detail: err instanceof OidcError ? err.message : "Couldn't load it" });
        }
      }
    } else {
      const pems = c.samlCertificate ? normalizeCertificates(c.samlCertificate).filter((p) => p.includes("CERTIFICATE")) : [];
      if (pems.length === 0) {
        checks.push({ label: "IdP certificate", ok: false, detail: "Missing" });
      } else {
        try {
          const cert = new X509Certificate(pems[0]);
          const notAfter = new Date(cert.validTo);
          const days = Math.floor((notAfter.getTime() - Date.now()) / 86400_000);
          checks.push({ label: "IdP certificate in date", ok: days > 0, detail: `Expires ${notAfter.toDateString()}${days >= 0 && days < 30 ? ` (in ${days} days)` : ""}` });
        } catch {
          checks.push({ label: "IdP certificate", ok: false, detail: "Couldn't be read" });
        }
      }
      checks.push({ label: "IdP SSO URL uses https", ok: Boolean(c.samlSsoUrl?.startsWith("https://")) });
      checks.push({ label: "IdP entity ID set", ok: Boolean(c.samlEntityId) });
      try {
        await samlFor(c, { cacheProvider: new InMemoryCacheProvider() }).getAuthorizeUrlAsync("", {});
        checks.push({ label: "Sign-in request can be built", ok: true });
      } catch (err) {
        checks.push({ label: "Sign-in request can be built", ok: false, detail: (err as Error)?.message?.slice(0, 200) });
      }
    }

    const ok = checks.every((x) => x.ok);
    return successResponse({ ok, checks, testSignInUrl: ok ? `/api/auth/sso/start?connection=${c.id}&test=1` : null });
  } catch (error) {
    return identityError(error, "POST /api/settings/sso/[id]/test");
  }
}

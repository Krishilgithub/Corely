/**
 * The in-flight SSO sign-in, kept in a short-lived encrypted cookie (AES-256-GCM, lib/crypto).
 *
 * Why a cookie and not the oauth_states table: oauth_states.user_id is required, and nobody is
 * signed in yet when SSO starts. The cookie binds the flow to the browser that started it (so a
 * login-CSRF can't plant someone else's code), it is single use (the state's hash is burned in
 * rate_limits on first use), and it expires after 10 minutes.
 *
 * SAML can't use this: the IdP POSTs cross-site, so a SameSite=Lax cookie isn't sent. SAML request
 * IDs are kept server-side instead (lib/sso/saml.ts).
 */
import { cookies } from "next/headers";
import { decrypt, encrypt } from "@/lib/crypto";
import { rateLimit, sha256 } from "@/lib/rate-limit";

export const SSO_FLOW_COOKIE = "corely_sso_flow";
export const SSO_FLOW_TTL_SEC = 10 * 60;

export interface SsoFlow {
  /** sha256 of the `state` sent to the IdP. */
  stateHash: string;
  nonce: string;
  codeVerifier: string;
  connectionId: string;
  /** Safe same-site path to land on afterwards. */
  next: string | null;
  /** Unix ms. */
  expiresAt: number;
}

export async function saveSsoFlow(flow: Omit<SsoFlow, "expiresAt">): Promise<void> {
  const value: SsoFlow = { ...flow, expiresAt: Date.now() + SSO_FLOW_TTL_SEC * 1000 };
  const store = await cookies();
  store.set(SSO_FLOW_COOKIE, encrypt(JSON.stringify(value)), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth/sso",
    maxAge: SSO_FLOW_TTL_SEC,
  });
}

/**
 * Reads and clears the flow cookie, and checks the returned `state` against it. Returns null when
 * there is no cookie, it was tampered with or expired, the state doesn't match, or this state was
 * already used.
 */
export async function takeSsoFlow(state: string | null): Promise<SsoFlow | null> {
  const store = await cookies();
  const raw = store.get(SSO_FLOW_COOKIE)?.value;
  store.delete({ name: SSO_FLOW_COOKIE, path: "/api/auth/sso" });
  if (!raw || !state || state.length > 256) return null;
  let flow: SsoFlow;
  try {
    flow = JSON.parse(decrypt(raw)) as SsoFlow;
  } catch {
    return null;
  }
  if (!flow || typeof flow.stateHash !== "string" || typeof flow.expiresAt !== "number") return null;
  if (flow.expiresAt < Date.now()) return null;
  if (sha256(state) !== flow.stateHash) return null;
  const first = await rateLimit({ key: `sso:state:${flow.stateHash}`, limit: 1, windowSec: SSO_FLOW_TTL_SEC * 2 });
  if (!first.success) return null;
  return flow;
}

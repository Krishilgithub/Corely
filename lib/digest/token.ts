/**
 * Signed one-click unsubscribe tokens for digest emails.
 *
 *   token = base64url(JSON {u: userId, p: "digest", v: 1}) + "." + base64url(HMAC-SHA256(payload))
 *
 * The key is DIGEST_TOKEN_SECRET, or a key derived from JWT_SECRET with a purpose label (so a session
 * key is never used directly). In production one of them must be set. Tokens do not expire (an old
 * email's link must still work) but only ever turn digests OFF for that one user, so a leaked link
 * can do no more than that. Rotating the secret invalidates old links.
 */
import { createHmac, timingSafeEqual } from "crypto";

const PURPOSE = "corely-digest-unsubscribe-v1";
const DEV_ONLY_SECRET = "dev-only-insecure-jwt-secret-do-not-use-in-production";

function key(env: Record<string, string | undefined> = process.env): Buffer {
  const own = env.DIGEST_TOKEN_SECRET?.trim();
  if (own) return Buffer.from(own, "utf8");
  const base = env.JWT_SECRET?.trim();
  if (!base) {
    if (env.NODE_ENV === "production") throw new Error("Set DIGEST_TOKEN_SECRET or JWT_SECRET to sign unsubscribe links.");
  }
  return createHmac("sha256", base || DEV_ONLY_SECRET).update(PURPOSE).digest();
}

const b64 = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");

export function createUnsubscribeToken(userId: string, env?: Record<string, string | undefined>): string {
  const payload = b64(JSON.stringify({ u: userId, p: "digest", v: 1 }));
  const sig = b64(createHmac("sha256", key(env)).update(payload).digest());
  return `${payload}.${sig}`;
}

/** The user id the token was made for, or null when it is malformed or the signature is wrong. */
export function verifyUnsubscribeToken(token: string | null | undefined, env?: Record<string, string | undefined>): string | null {
  if (!token || token.length > 512) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = createHmac("sha256", key(env)).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; p?: unknown; v?: unknown };
    if (body.p !== "digest" || body.v !== 1 || typeof body.u !== "string" || !/^[0-9a-f-]{36}$/i.test(body.u)) return null;
    return body.u;
  } catch {
    return null;
  }
}

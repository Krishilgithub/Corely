/**
 * Verified email domains (ENT-07). A workspace proves it owns a domain by publishing a DNS TXT
 * record `noviant-verification=<token>` on it. Verified domains route "Sign in with SSO" by email,
 * decide which SSO-asserted emails a workspace may sign in, and scope SSO enforcement.
 *
 * verified_domains.domain is globally unique. An unverified claim gives no rights, so another
 * workspace may take it over; a verified one can only be removed by its workspace.
 */
import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";

export const TXT_PREFIX = "noviant-verification=";
/** Records published before the product was renamed (it was Corely) still verify. */
const LEGACY_TXT_PREFIX = "corely-verification=";

/** Public email providers: nobody may claim these for SSO. */
const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "mail.com",
  "yandex.com", "yandex.ru", "zoho.com", "fastmail.com", "hey.com", "qq.com", "163.com",
]);

const DOMAIN_RE = /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/;

/** "Acme.COM." / "https://acme.com/x" / "@acme.com" → "acme.com"; null when it isn't a domain. */
export function normalizeDomain(input: string): string | null {
  let d = input.trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "").replace(/^@/, "").split(/[/?#]/)[0].replace(/\.$/, "");
  if (!DOMAIN_RE.test(d)) return null;
  return d;
}

export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAINS.has(domain);
}

/** The domain part of an email address, lower-cased; null when there isn't one. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  return normalizeDomain(email.slice(at + 1));
}

export function newVerificationToken(): string {
  return randomBytes(18).toString("base64url");
}

export function txtRecordValue(token: string): string {
  return `${TXT_PREFIX}${token}`;
}

export type TxtResolver = (domain: string) => Promise<string[][]>;

/**
 * Looks up the domain's TXT records and says whether one of them is exactly
 * `noviant-verification=<token>`. DNS errors (NXDOMAIN, no TXT records, timeouts) count as "not found".
 */
export async function checkDomainTxt(
  domain: string,
  token: string,
  resolver: TxtResolver = resolveTxt
): Promise<{ verified: boolean; error?: string }> {
  try {
    const records = await resolver(domain);
    // A long TXT value can arrive split into several strings: join each record's chunks.
    const values = records.map((chunks) => chunks.join("").trim());
    return { verified: values.includes(txtRecordValue(token)) || values.includes(`${LEGACY_TXT_PREFIX}${token}`) };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "ENODATA" || code === "ENOTFOUND") return { verified: false, error: "No TXT record found yet" };
    return { verified: false, error: "DNS lookup failed. Try again in a few minutes." };
  }
}

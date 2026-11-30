/**
 * SAML 2.0 sign-in (ENT-07) with @node-saml/node-saml: SP-initiated only.
 *
 * What a response must pass before anyone is signed in:
 * - the assertion is signed by the configured IdP certificate (wantAssertionsSigned),
 * - its Issuer is the configured IdP entity ID,
 * - its Audience is our SP entity ID,
 * - NotBefore / NotOnOrAfter hold, with 2 minutes of clock skew, and the assertion is at most
 *   10 minutes old,
 * - InResponseTo matches an AuthnRequest we sent in the last 10 minutes (consumed once; stored in
 *   the rate_limits table because the IdP's cross-site POST carries no SameSite=Lax cookie),
 * - the assertion ID was never accepted before (replay), and
 * - a bearer SubjectConfirmation's Recipient is our ACS URL (node-saml only warns about this, so we
 *   check it ourselves).
 */
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from "@node-saml/node-saml";
import type { SsoConnection } from "@prisma/client";
import { prisma } from "@/lib/db";
import { serviceProviderUrls } from "./connections";

export class SamlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SamlError";
  }
}

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 2 * 60 * 1000;
const EMAIL_FORMAT = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";

/**
 * node-saml cache on the rate_limits table: key = "saml:<kind>:<id>", reset_at = the moment the
 * entry was made (request IDs) or expires (assertion IDs). rate-limit housekeeping deletes rows a
 * day after reset_at.
 */
export function dbCacheProvider(namespace: string): CacheProvider {
  const k = (key: string) => `saml:${namespace}:${key}`.slice(0, 200);
  return {
    async saveAsync(key, value) {
      const createdAt = new Date(value);
      const at = Number.isNaN(createdAt.getTime()) ? new Date() : createdAt;
      await prisma.rateLimitBucket.upsert({
        where: { key: k(key) },
        create: { key: k(key), count: 1, resetAt: at },
        update: { count: 1, resetAt: at },
      });
      return { value, createdAt: at.getTime() };
    },
    async getAsync(key) {
      const row = await prisma.rateLimitBucket.findUnique({ where: { key: k(key) } });
      return row ? row.resetAt.toISOString() : null;
    },
    async removeAsync(key) {
      if (!key) return null;
      const rows = await prisma.$queryRaw<{ reset_at: Date }[]>`DELETE FROM rate_limits WHERE key = ${k(key)} RETURNING reset_at`;
      return rows[0] ? rows[0].reset_at.toISOString() : null;
    },
    async consumeAsync(key) {
      const rows = await prisma.$queryRaw<{ reset_at: Date }[]>`DELETE FROM rate_limits WHERE key = ${k(key)} RETURNING reset_at`;
      return rows[0] ? new Date(rows[0].reset_at).toISOString() : null;
    },
    async saveIfAbsentAsync(key, _value, expiresAtMs) {
      const expires = new Date(expiresAtMs).toISOString();
      // Insert, or take over an entry that has already expired; otherwise it's a replay.
      // reset_at is a UTC timestamp without time zone (like the rest of lib/rate-limit.ts).
      const rows = await prisma.$queryRaw<{ key: string }[]>`
        INSERT INTO rate_limits (key, count, reset_at)
        VALUES (${k(key)}, 1, (${expires}::timestamptz AT TIME ZONE 'UTC'))
        ON CONFLICT (key) DO UPDATE SET count = 1, reset_at = EXCLUDED.reset_at
        WHERE rate_limits.reset_at < (now() AT TIME ZONE 'UTC')
        RETURNING key`;
      return rows.length === 1;
    },
  };
}

/** PEM, a bare base64 body, or several certificates: normalized to a list of PEM certificates. */
export function normalizeCertificates(input: string): string[] {
  const text = input.trim();
  const pems = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (pems?.length) return pems.map((p) => p.trim());
  const body = text.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/=]{100,}$/.test(body)) {
    return [`-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`];
  }
  // A public key PEM is accepted too (node-saml supports it); used by tests.
  if (/-----BEGIN PUBLIC KEY-----/.test(text)) return [text];
  return [];
}

export interface SamlConnectionConfig {
  id: string;
  samlEntityId: string | null;
  samlSsoUrl: string | null;
  samlCertificate: string | null;
}

/** A node-saml instance for one connection. Throws SamlError when the connection is incomplete. */
export function samlFor(connection: SamlConnectionConfig, overrides: { cacheProvider?: CacheProvider } = {}): SAML {
  if (!connection.samlSsoUrl || !connection.samlEntityId || !connection.samlCertificate) {
    throw new SamlError("This SAML connection is missing the IdP SSO URL, entity ID or certificate.");
  }
  const certs = normalizeCertificates(connection.samlCertificate);
  if (certs.length === 0) throw new SamlError("The IdP certificate isn't a valid X.509 certificate.");
  const urls = serviceProviderUrls(connection.id);
  return new SAML({
    callbackUrl: urls.samlAcsUrl,
    entryPoint: connection.samlSsoUrl,
    issuer: urls.samlEntityId,
    audience: urls.samlEntityId,
    idpIssuer: connection.samlEntityId,
    idpCert: certs,
    identifierFormat: EMAIL_FORMAT,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: CLOCK_SKEW_MS,
    maxAssertionAgeMs: REQUEST_TTL_MS,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: REQUEST_TTL_MS,
    rejectReplayedAssertions: true,
    cacheProvider: overrides.cacheProvider ?? dbCacheProvider(connection.id),
    disableRequestedAuthnContext: true,
    signatureAlgorithm: "sha256",
  });
}

/** SP metadata XML for the IdP admin (entity ID, ACS URL, NameID format). */
export function serviceProviderMetadata(connection: Pick<SsoConnection, "id">): string {
  const urls = serviceProviderUrls(connection.id);
  // Metadata doesn't need the IdP's details; build it without them.
  const saml = new SAML({
    callbackUrl: urls.samlAcsUrl,
    issuer: urls.samlEntityId,
    idpCert: "unused",
    identifierFormat: EMAIL_FORMAT,
    wantAssertionsSigned: true,
  });
  return saml.generateServiceProviderMetadata(null, null);
}

/** The IdP redirect URL for a new AuthnRequest (its ID is remembered for InResponseTo). */
export async function samlAuthorizeUrl(connection: SamlConnectionConfig, relayState: string): Promise<string> {
  return samlFor(connection).getAuthorizeUrlAsync(relayState, {});
}

export interface SamlIdentity {
  email: string;
  name: string | null;
  subject: string;
}

type XmlNode = { $?: Record<string, string>; _?: string; [k: string]: unknown };

function first(v: unknown): XmlNode | undefined {
  return Array.isArray(v) ? (v[0] as XmlNode) : undefined;
}

/** Checks that a bearer SubjectConfirmation in the (verified) assertion names our ACS URL. */
export function assertRecipient(profile: Profile, acsUrl: string): void {
  const doc = profile.getAssertion?.() as { Assertion?: XmlNode } | undefined;
  const subject = first(doc?.Assertion?.Subject);
  const confirmations = (subject?.SubjectConfirmation as XmlNode[] | undefined) ?? [];
  const ok = confirmations.some((sc) => {
    if (sc.$?.Method !== "urn:oasis:names:tc:SAML:2.0:cm:bearer") return false;
    const data = first(sc.SubjectConfirmationData);
    return data?.$?.Recipient === acsUrl;
  });
  if (!ok) throw new SamlError("The SAML assertion isn't addressed to this ACS URL (Recipient). Check the ACS URL in the IdP app.");
}

function attr(profile: Profile, names: string[]): string | null {
  for (const n of names) {
    const v = profile[n];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v) && typeof v[0] === "string" && v[0].trim()) return v[0].trim();
  }
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Who signed in, from a profile node-saml has verified. */
export function identityFromProfile(profile: Profile): SamlIdentity {
  const email =
    attr(profile, [
      "email",
      "mail",
      "urn:oid:0.9.2342.19200300.100.1.3",
      "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
      "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
    ]) ?? (EMAIL_RE.test(profile.nameID || "") ? profile.nameID : null);
  if (!email || !EMAIL_RE.test(email)) {
    throw new SamlError("The SAML assertion has no email address. Send the email as the NameID (emailAddress format) or an `email` attribute.");
  }
  const given = attr(profile, ["firstName", "givenName", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname"]);
  const family = attr(profile, ["lastName", "surname", "sn", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname"]);
  const name =
    attr(profile, ["displayName", "name", "http://schemas.microsoft.com/identity/claims/displayname"]) ??
    ([given, family].filter(Boolean).join(" ") || null);
  return { email: email.toLowerCase(), name, subject: profile.nameID || email.toLowerCase() };
}

/** Validates a POSTed SAMLResponse for this connection and returns the signed-in identity. */
export async function validateSamlResponse(
  connection: SamlConnectionConfig,
  samlResponse: string,
  overrides: { cacheProvider?: CacheProvider } = {}
): Promise<SamlIdentity> {
  const saml = samlFor(connection, overrides);
  let profile: Profile | null;
  try {
    const result = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
    profile = result.profile;
    if (result.loggedOut || !profile) throw new SamlError("The SAML response has no sign-in in it.");
  } catch (err) {
    if (err instanceof SamlError) throw err;
    // node-saml messages describe what failed (signature, audience, time); no assertion contents.
    throw new SamlError(`The SAML response failed validation: ${(err as Error)?.message?.slice(0, 200) ?? "invalid"}`);
  }
  assertRecipient(profile, serviceProviderUrls(connection.id).samlAcsUrl);
  return identityFromProfile(profile);
}

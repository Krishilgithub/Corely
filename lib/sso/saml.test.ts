/**
 * SAML response validation against a test IdP key generated here with node:crypto.
 * No network, no database: an in-memory cache stands in for the rate_limits table.
 */
import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { SignedXml } from "xml-crypto";
import { InMemoryCacheProvider } from "@node-saml/node-saml";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const { validateSamlResponse, samlAuthorizeUrl, samlFor, serviceProviderMetadata, normalizeCertificates } = await import("./saml");
const { serviceProviderUrls } = await import("./connections");

const idp = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const idpPublicPem = idp.publicKey.export({ type: "spki", format: "pem" }).toString();
const idpPrivatePem = idp.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const otherPrivatePem = other.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const IDP_ENTITY = "http://www.okta.com/exk-test";
const connection = {
  id: randomUUID(),
  samlEntityId: IDP_ENTITY,
  samlSsoUrl: "https://idp.example.test/sso/saml",
  samlCertificate: idpPublicPem,
};
const urls = serviceProviderUrls(connection.id);

/** Sends an AuthnRequest (remembering its ID in `cache`) and returns that ID. */
async function startRequest(cache: InMemoryCacheProvider): Promise<string> {
  const url = await samlFor(connection, { cacheProvider: cache }).getAuthorizeUrlAsync("", {});
  const req = new URL(url).searchParams.get("SAMLRequest")!;
  const xml = inflateRawSync(Buffer.from(req, "base64")).toString("utf8");
  return /ID="([^"]+)"/.exec(xml)![1];
}

function iso(offsetMs: number) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function assertionXml(opts: {
  id: string;
  inResponseTo: string;
  email: string;
  audience?: string;
  recipient?: string;
  issuer?: string;
  notOnOrAfter?: string;
}) {
  const notOnOrAfter = opts.notOnOrAfter ?? iso(5 * 60_000);
  return `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${opts.id}" IssueInstant="${iso(0)}" Version="2.0">` +
    `<saml:Issuer>${opts.issuer ?? IDP_ENTITY}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.email}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData InResponseTo="${opts.inResponseTo}" NotOnOrAfter="${notOnOrAfter}" Recipient="${opts.recipient ?? urls.samlAcsUrl}"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${iso(-60_000)}" NotOnOrAfter="${notOnOrAfter}">` +
    `<saml:AudienceRestriction><saml:Audience>${opts.audience ?? urls.samlEntityId}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${iso(0)}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `<saml:AttributeStatement><saml:Attribute Name="displayName"><saml:AttributeValue>Ada Lovelace</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
    `</saml:Assertion>`;
}

function sign(xml: string, id: string, privateKey = idpPrivatePem) {
  const sig = new SignedXml({ privateKey, signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#" });
  sig.addReference({
    xpath: `//*[@ID='${id}']`,
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  sig.computeSignature(xml, { location: { reference: `//*[@ID='${id}']/*[local-name()='Issuer']`, action: "after" } });
  return sig.getSignedXml();
}

function responseXml(assertion: string, inResponseTo: string) {
  return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${randomUUID()}" Version="2.0" IssueInstant="${iso(0)}" Destination="${urls.samlAcsUrl}" InResponseTo="${inResponseTo}">` +
    `<saml:Issuer>${IDP_ENTITY}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    assertion +
    `</samlp:Response>`;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

async function build(cache: InMemoryCacheProvider, overrides: Partial<Parameters<typeof assertionXml>[0]> & { key?: string; tamper?: (xml: string) => string; unsigned?: boolean } = {}) {
  const requestId = await startRequest(cache);
  const id = `_a${randomUUID()}`;
  const raw = assertionXml({ id, inResponseTo: requestId, email: "Ada@Acme.test", ...overrides });
  let assertion = overrides.unsigned ? raw : sign(raw, id, overrides.key);
  if (overrides.tamper) assertion = overrides.tamper(assertion);
  return b64(responseXml(assertion, requestId));
}

describe("SAML response validation", () => {
  it("accepts a correctly signed response for an outstanding request", async () => {
    const cache = new InMemoryCacheProvider();
    const identity = await validateSamlResponse(connection, await build(cache), { cacheProvider: cache });
    expect(identity.email).toBe("ada@acme.test");
    expect(identity.name).toBe("Ada Lovelace");
  });

  it("rejects the same response twice (InResponseTo consumed / replay)", async () => {
    const cache = new InMemoryCacheProvider();
    const resp = await build(cache);
    await validateSamlResponse(connection, resp, { cacheProvider: cache });
    await expect(validateSamlResponse(connection, resp, { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects a response to a request we never sent (IdP-initiated or forged InResponseTo)", async () => {
    const cache = new InMemoryCacheProvider();
    const id = `_a${randomUUID()}`;
    const assertion = sign(assertionXml({ id, inResponseTo: "_never-sent", email: "ada@acme.test" }), id);
    await expect(validateSamlResponse(connection, b64(responseXml(assertion, "_never-sent")), { cacheProvider: cache })).rejects.toThrow();
  });

  it("rejects an unsigned assertion", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(validateSamlResponse(connection, await build(cache, { unsigned: true }), { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects an assertion signed by another key", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(validateSamlResponse(connection, await build(cache, { key: otherPrivatePem }), { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects a signed assertion that was changed afterwards", async () => {
    const cache = new InMemoryCacheProvider();
    const resp = await build(cache, { tamper: (xml) => xml.replace(/Ada@Acme\.test/g, "ceo@acme.test") });
    await expect(validateSamlResponse(connection, resp, { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects the wrong audience", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(validateSamlResponse(connection, await build(cache, { audience: "https://evil.test/sp" }), { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects the wrong IdP issuer", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(validateSamlResponse(connection, await build(cache, { issuer: "http://other-idp.test" }), { cacheProvider: cache })).rejects.toThrow(/failed validation/);
  });

  it("rejects an expired assertion", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(
      validateSamlResponse(connection, await build(cache, { notOnOrAfter: iso(-10 * 60_000) }), { cacheProvider: cache })
    ).rejects.toThrow(/failed validation/);
  });

  it("rejects an assertion addressed to another ACS URL (Recipient)", async () => {
    const cache = new InMemoryCacheProvider();
    await expect(
      validateSamlResponse(connection, await build(cache, { recipient: "https://evil.test/acs" }), { cacheProvider: cache })
    ).rejects.toThrow(/Recipient/);
  });

  it("builds an AuthnRequest to the IdP and SP metadata with our ACS URL", async () => {
    const url = await samlFor(connection, { cacheProvider: new InMemoryCacheProvider() }).getAuthorizeUrlAsync("relay", {});
    expect(url.startsWith(connection.samlSsoUrl)).toBe(true);
    expect(typeof samlAuthorizeUrl).toBe("function");
    const xml = serviceProviderMetadata({ id: connection.id });
    expect(xml).toContain(urls.samlAcsUrl);
    expect(xml).toContain(`entityID="${urls.samlEntityId}"`);
  });

  it("normalizes certificates pasted as PEM or bare base64", () => {
    const body = "MII" + "A".repeat(200);
    expect(normalizeCertificates(body)[0]).toContain("-----BEGIN CERTIFICATE-----");
    expect(normalizeCertificates("not a cert")).toEqual([]);
  });
});

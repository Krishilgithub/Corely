import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { hubspotSignatureUri, mergeHubSpotHints, planHubSpotEvents, signHubSpotV3, verifyHubSpotSignature } from "./hubspot-webhooks";

const SECRET = "hubspot-client-secret";
const URI = "https://noviant.krishilagrawal.dev/api/webhooks/hubspot";

describe("HubSpot signature v3", () => {
  const body = JSON.stringify([{ objectId: 1, subscriptionType: "deal.propertyChange", portalId: 7 }]);
  const now = 1_764_000_000_000;
  const timestamp = String(now - 1000);

  it("matches HubSpot's documented construction: base64(HMAC-SHA256(secret, method + uri + body + timestamp))", () => {
    const expected = createHmac("sha256", SECRET).update(`POST${URI}${body}${timestamp}`).digest("base64");
    expect(signHubSpotV3({ method: "post", uri: URI, body, timestamp, secret: SECRET })).toBe(expected);
  });

  it("accepts a valid signature from any candidate URI", () => {
    const signature = signHubSpotV3({ method: "POST", uri: URI, body, timestamp, secret: SECRET });
    expect(verifyHubSpotSignature({ method: "POST", uris: ["http://internal:3000/api/webhooks/hubspot", URI], body, timestamp, signature, secret: SECRET, now })).toBe(true);
  });

  it("rejects wrong secrets, altered bodies, missing headers and stale or future timestamps", () => {
    const signature = signHubSpotV3({ method: "POST", uri: URI, body, timestamp, secret: SECRET });
    const base = { method: "POST", uris: [URI], body, timestamp, signature, secret: SECRET, now };
    expect(verifyHubSpotSignature({ ...base, secret: "other" })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, body: body.replace("7", "8") })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, signature: null })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, timestamp: null })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, secret: undefined })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, now: now + 6 * 60_000 })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, now: now - 6 * 60_000 })).toBe(false);
    expect(verifyHubSpotSignature({ ...base, timestamp: "not-a-number" })).toBe(false);
  });

  it("decodes the characters HubSpot decodes before signing, and only those", () => {
    expect(hubspotSignatureUri("https://x.test/hook%3Fa%3Ab%2Cc%40d%20e%3D")).toBe("https://x.test/hook?a:b,c@d%20e%3D");
    const encoded = `${URI}?portal%3A7`;
    const sig = signHubSpotV3({ method: "POST", uri: `${URI}?portal:7`, body, timestamp, secret: SECRET });
    expect(verifyHubSpotSignature({ method: "POST", uris: [encoded], body, timestamp, signature: sig, secret: SECRET, now })).toBe(true);
  });
});

describe("HubSpot webhook events", () => {
  it("deletes on deletion/privacy deletion, re-reads changes, and groups by portal", () => {
    const plans = planHubSpotEvents([
      { portalId: 7, subscriptionType: "contact.deletion", objectId: 11 },
      { portalId: 7, subscriptionType: "contact.privacyDeletion", objectId: 12 },
      { portalId: 7, subscriptionType: "deal.propertyChange", objectId: 900, propertyName: "dealstage" },
      { portalId: 7, subscriptionType: "deal.creation", objectId: 901 },
      { portalId: 8, subscriptionType: "object.propertyChange", objectTypeId: "0-5", objectId: 30 },
      { portalId: 8, subscriptionType: "company.propertyChange", objectId: 40 },
      { portalId: 8, subscriptionType: "company.deletion", objectId: 40 },
    ]);
    expect(plans.get("7")).toEqual({
      deleteExternalIds: ["hubspot-contacts-11", "hubspot-contacts-12"],
      hint: { provider: "hubspot", objects: { deals: ["900", "901"] } },
    });
    // A record deleted later in the same delivery is not re-read.
    expect(plans.get("8")).toEqual({ deleteExternalIds: ["hubspot-companies-40"], hint: { provider: "hubspot", objects: { tickets: ["30"] } } });
  });

  it("handles merges and association changes", () => {
    const plans = planHubSpotEvents([
      { portalId: 7, subscriptionType: "contact.merge", objectId: 5, primaryObjectId: 5, mergedObjectIds: [5, 6, 7] },
      { portalId: 7, subscriptionType: "contact.associationChange", fromObjectId: 5, toObjectId: 100, associationType: "CONTACT_TO_COMPANY" },
      { portalId: 7, subscriptionType: "nonsense" },
    ]);
    expect(plans.get("7")).toEqual({
      deleteExternalIds: ["hubspot-contacts-6", "hubspot-contacts-7"],
      hint: { provider: "hubspot", objects: { contacts: ["5"], companies: ["100"] } },
    });
  });

  it("merges hints of queued syncs", () => {
    const merged = mergeHubSpotHints({ provider: "hubspot", objects: { deals: ["1"], contacts: ["2"] } }, { provider: "hubspot", objects: { deals: ["3"] } });
    expect(merged).toEqual({ provider: "hubspot", objects: { contacts: ["2"], deals: ["1", "3"] } });
    expect(mergeHubSpotHints(null, { provider: "hubspot", objects: { deals: ["3"] } })).toEqual({ provider: "hubspot", objects: { deals: ["3"] } });
  });
});

import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import {
  signAtlassianPayload,
  verifyAtlassianSignature,
  verifyAtlassianWebhookJwt,
  planJiraEvent,
  planConfluenceEvent,
  mergeJiraHints,
  mergeConfluenceHints,
  payloadSite,
  siteMatches,
} from "./atlassian-webhooks";

const SECRET = "client-secret-for-tests";

async function jwt(secret = SECRET, exp: string | number = "5m", alg = "HS256") {
  return new SignJWT({ iss: "jira" }).setProtectedHeader({ alg }).setIssuedAt().setExpirationTime(exp).sign(new TextEncoder().encode(secret));
}

describe("Atlassian webhook verification", () => {
  it("accepts a valid X-Hub-Signature and rejects tampering, wrong secrets and junk", () => {
    const body = JSON.stringify({ webhookEvent: "jira:issue_updated" });
    const sig = signAtlassianPayload(body, "s3cret");
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyAtlassianSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyAtlassianSignature(body, sig.toUpperCase().replace("SHA256", "sha256"), "s3cret")).toBe(true);
    expect(verifyAtlassianSignature(`${body} `, sig, "s3cret")).toBe(false);
    expect(verifyAtlassianSignature(body, sig, "other")).toBe(false);
    expect(verifyAtlassianSignature(body, "sha1=abc", "s3cret")).toBe(false);
    expect(verifyAtlassianSignature(body, null, "s3cret")).toBe(false);
    expect(verifyAtlassianSignature(body, sig, null)).toBe(false);
  });

  it("verifies the HS256 JWT signed with the app's client secret", async () => {
    expect(await verifyAtlassianWebhookJwt(`JWT ${await jwt()}`, SECRET)).toMatchObject({ iss: "jira" });
    expect(await verifyAtlassianWebhookJwt(`Bearer ${await jwt()}`, SECRET)).toMatchObject({ iss: "jira" });
    expect(await verifyAtlassianWebhookJwt(`JWT ${await jwt("wrong-secret")}`, SECRET)).toBeNull();
    expect(await verifyAtlassianWebhookJwt(`JWT ${await jwt(SECRET, Math.floor(Date.now() / 1000) - 3600)}`, SECRET)).toBeNull();
    expect(await verifyAtlassianWebhookJwt(`JWT ${await jwt(SECRET, "5m", "HS512")}`, SECRET)).toBeNull();
    expect(await verifyAtlassianWebhookJwt("JWT not.a.jwt", SECRET)).toBeNull();
    expect(await verifyAtlassianWebhookJwt(null, SECRET)).toBeNull();
    expect(await verifyAtlassianWebhookJwt(`JWT ${await jwt()}`, "")).toBeNull();
  });
});

describe("Atlassian webhook planning", () => {
  it("deletes deleted Jira issues and hints everything else", () => {
    expect(planJiraEvent({ webhookEvent: "jira:issue_deleted", issue: { id: "10001" } })).toEqual({ deleteExternalIds: ["jira-issue-10001"], hint: null });
    expect(planJiraEvent({ webhookEvent: "jira:issue_updated", issue: { id: 10002 } })).toEqual({ deleteExternalIds: [], hint: { provider: "jira", issueIds: ["10002"] } });
    expect(planJiraEvent({ webhookEvent: "comment_deleted", issue: { id: "7" }, comment: { id: "1" } })?.hint).toEqual({ provider: "jira", issueIds: ["7"] });
    expect(planJiraEvent({ webhookEvent: "project_deleted", project: { id: "1" } })?.hint).toEqual({ provider: "jira", projects: true });
    expect(planJiraEvent({ webhookEvent: "user_created" })).toBeNull();
    expect(planJiraEvent({ webhookEvent: "jira:issue_updated" })).toBeNull();
  });

  it("takes Confluence content ids (or the container of a comment/attachment)", () => {
    expect(planConfluenceEvent({ page: { id: 123 } })).toEqual({ provider: "confluence", contentIds: ["123"] });
    expect(planConfluenceEvent({ blog: { id: "9" } })).toEqual({ provider: "confluence", contentIds: ["9"] });
    expect(planConfluenceEvent({ comment: { id: "c1", parent: { id: "55" } } })).toEqual({ provider: "confluence", contentIds: ["55"] });
    expect(planConfluenceEvent({ attachment: { id: "att1", container: { id: "77" } } })).toEqual({ provider: "confluence", contentIds: ["77"] });
    expect(planConfluenceEvent({ space: { key: "ENG" } })).toEqual({ provider: "confluence", spaces: true });
    expect(planConfluenceEvent({ page: { id: "../etc" } })).toBeNull();
  });

  it("merges queued hints", () => {
    expect(mergeJiraHints({ provider: "jira", issueIds: ["1"] }, { provider: "jira", issueIds: ["2", "1"], projects: true })).toEqual({ provider: "jira", issueIds: ["1", "2"], projects: true });
    expect(mergeJiraHints(null, { provider: "jira", issueIds: ["3"] })).toEqual({ provider: "jira", issueIds: ["3"] });
    expect(mergeConfluenceHints({ provider: "confluence", contentIds: ["1"] }, { provider: "confluence", contentIds: ["2"] })).toEqual({ provider: "confluence", contentIds: ["1", "2"] });
  });

  it("reads the delivering site from the payload", () => {
    const cloudId = "1a2b3c4d-1111-2222-3333-444455556666";
    expect(payloadSite({ issue: { self: `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/2/issue/1` } })).toEqual({ cloudId, host: undefined });
    expect(payloadSite({ issue: { self: "https://acme.atlassian.net/rest/api/2/issue/1" } })).toEqual({ cloudId: undefined, host: "acme.atlassian.net" });
    expect(siteMatches({ cloudId: cloudId.toUpperCase() }, { cloudId })).toBe(true);
    expect(siteMatches({ siteUrl: "https://acme.atlassian.net" }, { host: "acme.atlassian.net" })).toBe(true);
    expect(siteMatches({ siteUrl: "https://other.atlassian.net" }, { host: "acme.atlassian.net" })).toBe(false);
    expect(siteMatches({}, {})).toBe(false);
  });
});

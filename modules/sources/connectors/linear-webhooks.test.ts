import { describe, expect, it } from "vitest";
import {
  signLinearPayload,
  verifyLinearSignature,
  isFreshLinearDelivery,
  planLinearEvent,
  mergeLinearHints,
} from "./linear-webhooks";
import { teamAccess, combineAccess, linearIssueText } from "./linear";

describe("Linear webhook signatures", () => {
  const body = JSON.stringify({ action: "update", type: "Issue", data: { id: "i1" } });
  it("accepts the right hex HMAC only", () => {
    const sig = signLinearPayload(body, "whsec");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyLinearSignature(body, sig, "whsec")).toBe(true);
    expect(verifyLinearSignature(body, sig.toUpperCase(), "whsec")).toBe(true);
    expect(verifyLinearSignature(body, sig, "nope")).toBe(false);
    expect(verifyLinearSignature(`${body}x`, sig, "whsec")).toBe(false);
    expect(verifyLinearSignature(body, null, "whsec")).toBe(false);
    expect(verifyLinearSignature(body, sig, undefined)).toBe(false);
  });

  it("refuses stale or missing timestamps (replay)", () => {
    const now = 1_700_000_000_000;
    expect(isFreshLinearDelivery(now - 30_000, now)).toBe(true);
    expect(isFreshLinearDelivery(now - 10 * 60_000, now)).toBe(false);
    expect(isFreshLinearDelivery(undefined, now)).toBe(false);
  });
});

describe("planLinearEvent", () => {
  it("removes deleted/trashed issues and hints updated ones", () => {
    expect(planLinearEvent({ action: "remove", type: "Issue", data: { id: "i1" } })?.deleteExternalIds).toEqual(["linear-issue-i1"]);
    expect(planLinearEvent({ action: "update", type: "Issue", data: { id: "i1", trashed: true } })?.deleteExternalIds).toEqual(["linear-issue-i1"]);
    expect(planLinearEvent({ action: "update", type: "Issue", data: { id: "i1" } })?.hint).toEqual({ provider: "linear", issueIds: ["i1"] });
  });

  it("comments refresh their issue; removed projects take their updates with them", () => {
    expect(planLinearEvent({ action: "remove", type: "Comment", data: { id: "c1", issueId: "i9" } })?.hint?.issueIds).toEqual(["i9"]);
    const project = planLinearEvent({ action: "remove", type: "Project", data: { id: "p1" } });
    expect(project?.deleteExternalIds).toEqual(["linear-project-p1"]);
    expect(project?.deletePrefixes).toEqual(["linear-project-p1-update-"]);
    expect(planLinearEvent({ action: "remove", type: "ProjectUpdate", data: { id: "u1", projectId: "p1" } })?.deleteExternalIds).toEqual([
      "linear-project-p1-update-u1",
    ]);
    expect(planLinearEvent({ action: "remove", type: "Document", data: { id: "d1" } })?.deleteExternalIds).toEqual(["linear-document-d1"]);
    expect(planLinearEvent({ action: "create", type: "Reaction", data: { id: "r1" } })).toBeNull();
  });

  it("merges hints", () => {
    const merged = mergeLinearHints({ provider: "linear", issueIds: ["a"] }, { provider: "linear", issueIds: ["b", "a"], documentIds: ["d"] });
    expect(merged).toEqual({ provider: "linear", issueIds: ["a", "b"], projectIds: [], projectUpdateIds: [], documentIds: ["d"] });
  });
});

describe("Linear access mapping", () => {
  it("private teams are restricted to members (ids + emails), public teams follow the source", () => {
    expect(teamAccess({ id: "t", name: "T", private: false }, null, "v")).toEqual({ mode: "source" });
    const a = teamAccess({ id: "t", name: "T", private: true }, [{ id: "u1", email: "U1@x.test" }], "v");
    expect(a).toEqual({
      mode: "restricted",
      principals: [
        { type: "external_user", provider: "linear", id: "u1" },
        { type: "email", id: "u1@x.test" },
        { type: "external_user", provider: "linear", id: "v" },
      ],
    });
  });

  it("projects are restricted only when every team is private", () => {
    const priv = { mode: "restricted" as const, principals: [{ type: "external_user" as const, provider: "linear", id: "a" }] };
    const priv2 = { mode: "restricted" as const, principals: [{ type: "external_user" as const, provider: "linear", id: "b" }] };
    expect(combineAccess([priv, { mode: "source" }])).toEqual({ mode: "source" });
    expect(combineAccess([])).toEqual({ mode: "source" });
    expect(combineAccess([priv, priv2]).principals?.map(p => p.id)).toEqual(["a", "b"]);
  });

  it("renders issues with comments and archive state", () => {
    const text = linearIssueText(
      { id: "1", identifier: "ENG-1", title: "Fix", url: "u", updatedAt: "2026-01-01T00:00:00Z", archivedAt: "2026-02-01T00:00:00Z", priority: 2 },
      [{ id: "c", body: "done", createdAt: "2026-01-02T00:00:00Z", user: { name: "Ann" } }]
    );
    expect(text).toContain("Archived");
    expect(text).toContain("Priority: High");
    expect(text).toContain("Ann: done");
  });
});

import { describe, expect, it } from "vitest";
import {
  connectBlock,
  effectiveRule,
  exclusionReason,
  intervalAllowed,
  mergeExclude,
  readConnectorPolicy,
  readConnectorRequests,
  visibilityAllowed,
  withConnectorPolicy,
  EMPTY_EXCLUDE,
} from "./connector-policy";

const member = { roleId: "role-dev", permissions: ["sources:read", "sources:write"] };
const admin = { roleId: "role-admin", permissions: ["sources:read", "sources:write", "sources:manage"] };
const viewer = { roleId: "role-viewer", permissions: ["sources:read"] };

describe("reading the stored policy", () => {
  it("nothing stored means every connector on, with today's behaviour", () => {
    const rule = effectiveRule(readConnectorPolicy({}), "slack");
    expect(rule).toMatchObject({ availability: "on", actions: "allowed", defaultVisibility: null, lockVisibility: false, configured: false });
  });

  it("drops malformed values and keeps other workspace settings", () => {
    const policy = readConnectorPolicy({
      connectorPolicy: {
        defaultAvailability: "nope",
        connectors: {
          slack: { availability: "admins", actions: "explode", minIntervalMinutes: -5, exclude: { keywords: ["salary", 3, " "], olderThanMonths: 12 } },
          "bad type!": { availability: "off" },
        },
      },
    });
    expect(policy.defaultAvailability).toBe("on");
    expect(Object.keys(policy.connectors)).toEqual(["slack"]);
    expect(policy.connectors.slack).toEqual({ availability: "admins", exclude: { keywords: ["salary"], locations: [], olderThanMonths: 12, fileTypes: [] } });
    expect(withConnectorPolicy({ bots: { a: 1 } }, policy)).toMatchObject({ bots: { a: 1 }, connectorPolicy: policy });
  });

  it("a lock without a default visibility does nothing", () => {
    const rule = effectiveRule(readConnectorPolicy({ connectorPolicy: { connectors: { notion: { lockVisibility: true } } } }), "notion");
    expect(rule.lockVisibility).toBe(false);
  });

  it("unconfigured connectors follow the workspace default", () => {
    const policy = readConnectorPolicy({ connectorPolicy: { defaultAvailability: "admins", connectors: { slack: { availability: "on" } } } });
    expect(effectiveRule(policy, "slack").availability).toBe("on");
    expect(effectiveRule(policy, "box").availability).toBe("admins");
  });

  it("reads requests and skips broken ones", () => {
    const reqs = readConnectorRequests({ connectorRequests: [{ id: "1", type: "gmail", kind: "connect", userId: "u" }, { id: "2" }] });
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ id: "1", userName: "A member", roleId: null, note: null });
  });
});

describe("who may connect", () => {
  const rule = (r: object) => effectiveRule(readConnectorPolicy({ connectorPolicy: { connectors: { hubspot: r } } }), "hubspot");

  it("on: anyone with sources:write", () => {
    expect(connectBlock(rule({}), member)).toBeNull();
    expect(connectBlock(rule({}), viewer)).toBe("no_permission");
  });

  it("admins only: people who manage sources", () => {
    expect(connectBlock(rule({ availability: "admins" }), member)).toBe("admins_only");
    expect(connectBlock(rule({ availability: "admins" }), admin)).toBeNull();
  });

  it("off: nobody, admins included", () => {
    expect(connectBlock(rule({ availability: "off" }), admin)).toBe("off");
  });

  it("chosen roles: only those roles, plus admins", () => {
    const r = rule({ connectRoleIds: ["role-pm"] });
    expect(connectBlock(r, member)).toBe("role");
    expect(connectBlock(r, { ...member, roleId: "role-pm" })).toBeNull();
    expect(connectBlock(r, admin)).toBeNull();
  });

  it("chosen teams: members of those teams, alone or alongside chosen roles", () => {
    const teams = rule({ connectTeamIds: ["team-support"] });
    expect(connectBlock(teams, member)).toBe("role");
    expect(connectBlock(teams, { ...member, teamIds: ["team-sales"] })).toBe("role");
    expect(connectBlock(teams, { ...member, teamIds: ["team-sales", "team-support"] })).toBeNull();
    const both = rule({ connectRoleIds: ["role-pm"], connectTeamIds: ["team-support"] });
    expect(connectBlock(both, { ...member, roleId: "role-pm" })).toBeNull();
    expect(connectBlock(both, { ...member, teamIds: ["team-support"] })).toBeNull();
    expect(connectBlock(both, member)).toBe("role");
  });

  it("reads team ids from stored settings and drops junk", () => {
    const p = readConnectorPolicy({ connectorPolicy: { connectors: { slack: { connectTeamIds: ["t1", 4, "t1", ""] } } } });
    expect(effectiveRule(p, "slack").connectTeamIds).toEqual(["t1"]);
  });
});

describe("visibility lock and schedule limit", () => {
  const locked = effectiveRule(
    readConnectorPolicy({ connectorPolicy: { connectors: { slack: { defaultVisibility: "roles", defaultRoleIds: ["a", "b"], lockVisibility: true, minIntervalMinutes: 60 } } } }),
    "slack"
  );

  it("members can narrow but not widen", () => {
    expect(visibilityAllowed(locked, member, "private", [])).toBe(true);
    expect(visibilityAllowed(locked, member, "roles", ["a"])).toBe(true);
    expect(visibilityAllowed(locked, member, "roles", ["a", "c"])).toBe(false);
    expect(visibilityAllowed(locked, member, "everyone", [])).toBe(false);
  });

  it("admins aren't bound by the lock", () => {
    expect(visibilityAllowed(locked, admin, "everyone", [])).toBe(true);
  });

  it("schedule can't be faster than the limit", () => {
    expect(intervalAllowed(locked, 30)).toBe(false);
    expect(intervalAllowed(locked, 60)).toBe(true);
    expect(intervalAllowed(effectiveRule(readConnectorPolicy({}), "slack"), 15)).toBe(true);
  });
});

describe("exclusion rules", () => {
  const now = Date.parse("2026-12-09T00:00:00Z");
  const rules = { keywords: ["Salary"], locations: ["#exec", "HR"], olderThanMonths: 12, fileTypes: ["xlsx"] };

  it("keeps everything when there are no rules", () => {
    expect(exclusionReason({ title: "Salary bands" }, EMPTY_EXCLUDE)).toBeNull();
  });

  it("matches words in the title or link, ignoring case", () => {
    expect(exclusionReason({ title: "2027 salary bands" }, rules, now)).toBe('matches the word "Salary"');
    expect(exclusionReason({ title: "Bands", url: "https://x.test/salary/2027" }, rules, now)).not.toBeNull();
  });

  it("matches channels, folders and projects from metadata, # optional", () => {
    expect(exclusionReason({ title: "standup", metadata: { scopes: [{ type: "channel", id: "C1", name: "exec" }] } }, rules, now)).toBe('is in "#exec"');
    expect(exclusionReason({ title: "Policy", metadata: { folderPath: "Company/HR/Policies" } }, rules, now)).toBe('is in "HR"');
    expect(exclusionReason({ title: "Policy", metadata: { author: "HR team" } }, rules, now)).toBeNull();
  });

  it("leaves out old items only when the tool says when they changed", () => {
    expect(exclusionReason({ title: "Old plan", sourceUpdatedAt: new Date("2025-06-01") }, rules, now)).toBe("is older than 12 months");
    expect(exclusionReason({ title: "Old plan", sourceUpdatedAt: new Date("2026-06-01") }, rules, now)).toBeNull();
    expect(exclusionReason({ title: "Old plan" }, rules, now)).toBeNull();
  });

  it("matches file types from the type or the file name", () => {
    expect(exclusionReason({ title: "budget.XLSX" }, rules, now)).toBe("is a .xlsx file");
    expect(exclusionReason({ title: "budget", fileType: "xlsx" }, rules, now)).toBe("is a .xlsx file");
    expect(exclusionReason({ title: "budget", fileType: "google_sheets" }, rules, now)).toBeNull();
  });

  it("merges the admin's and the source's rules, keeping the stricter age", () => {
    const merged = mergeExclude(rules, { keywords: ["offer"], locations: [], olderThanMonths: 6, fileTypes: ["xlsx", "csv"] });
    expect(merged).toEqual({ keywords: ["Salary", "offer"], locations: ["#exec", "HR"], olderThanMonths: 6, fileTypes: ["xlsx", "csv"] });
  });
});

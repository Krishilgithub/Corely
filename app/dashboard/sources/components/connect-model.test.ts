import { describe, expect, it } from "vitest";
import { readConnectorPolicy } from "@/lib/connector-policy";
import { CONNECTORS } from "./catalog";
import { CONNECTOR_FACTS } from "./catalog/facts";
import { audienceText, meterText, rowStatus, ruleFor, syncText, toolRequestTally, type PolicyData } from "./connect-model";
import type { Source } from "./source-utils";

const src = (type: string, status: Source["status"] = "synced") =>
  ({ id: `${type}-${status}`, name: type, type, status, itemsIndexed: 1, lastSyncedAt: null, errorMessage: null }) as Source;

const data = (over: Partial<PolicyData> = {}): PolicyData => ({
  canManage: false,
  policy: readConnectorPolicy({}),
  setUp: {},
  blocks: {},
  actions: {},
  usage: { sources: 2, limit: 5, plan: "Free" },
  requests: [],
  health: null,
  roles: [{ id: "r1", name: "Sales" }],
  ...over,
});

describe("connector facts", () => {
  it("every connectable tool says what it never reads and what access it asks for", () => {
    for (const c of CONNECTORS) {
      const f = CONNECTOR_FACTS[c.type];
      expect(f, c.type).toBeDefined();
      expect(f.neverReads.length, c.type).toBeGreaterThan(0);
      expect(f.access.length, c.type).toBeGreaterThan(0);
      expect(f.defaultAudience, c.type).toBeTruthy();
    }
  });
});

describe("row status", () => {
  it("connected, several, and needs attention", () => {
    expect(rowStatus("slack", [src("slack")], data())).toMatchObject({ kind: "connected", label: "Connected", canConnect: true });
    expect(rowStatus("slack", [src("slack"), src("slack", "idle")], data()).label).toBe("2 connected");
    expect(rowStatus("slack", [src("slack", "error")], data())).toMatchObject({ kind: "attention", tone: "warning" });
  });

  it("not set up on the server wins over everything", () => {
    expect(rowStatus("zendesk", [], data({ setUp: { zendesk: false }, blocks: { zendesk: "off" } }))).toMatchObject({ kind: "not_set_up", canConnect: false });
  });

  it("policy blocks, and a sent request", () => {
    expect(rowStatus("gmail", [], data({ blocks: { gmail: "off" } }))).toMatchObject({ kind: "off", label: "Off", canConnect: false });
    expect(rowStatus("hubspot", [], data({ blocks: { hubspot: "role" } })).label).toBe("Not for your role or team");
    const req = { id: "q", type: "gmail", kind: "connect" as const, userId: "u", userName: "Sam", roleId: null, note: null, at: "" };
    expect(rowStatus("gmail", [], data({ blocks: { gmail: "off" } }), [req]).kind).toBe("requested");
  });

  it("works before the policy has loaded", () => {
    expect(rowStatus("notion", [], null)).toMatchObject({ kind: "available", canConnect: true });
  });
});

describe("detail text", () => {
  it("names the admin's default roles and the lock", () => {
    const d = data({ policy: readConnectorPolicy({ connectorPolicy: { connectors: { hubspot: { defaultVisibility: "roles", defaultRoleIds: ["r1"], lockVisibility: true } } } }) });
    expect(audienceText(ruleFor(d, "hubspot"), d.roles, "fallback")).toBe("Sales (set by an admin). Members can't share it wider.");
    expect(audienceText(ruleFor(d, "notion"), d.roles, "fallback")).toBe("fallback");
  });

  it("describes the schedule and its limit", () => {
    const d = data({ policy: readConnectorPolicy({ connectorPolicy: { connectors: { slack: { defaultIntervalMinutes: 360, minIntervalMinutes: 60 } } } }) });
    expect(syncText(ruleFor(d, "slack"))).toBe("Syncs every 6 hours by default. At most every hour. You choose what to index before the first sync starts.");
  });

  it("plan meter", () => {
    expect(meterText({ sources: 2, limit: 5, plan: "Free" })).toEqual({ text: "2 of 5 sources on Free", full: false, ratio: 0.4 });
    expect(meterText({ sources: 5, limit: 5, plan: "Free" }).full).toBe(true);
    expect(meterText({ sources: 9, limit: null, plan: "Business" }).ratio).toBeNull();
  });

  it("tallies tool requests by name, most asked first", () => {
    const r = (id: string, note: string, userName: string) => ({ id, type: "other", kind: "notify" as const, userId: id, userName, roleId: null, note, at: "" });
    const tally = toolRequestTally([r("1", "Gong", "A"), r("2", "gong ", "B"), r("3", "Figma", "C")]);
    expect(tally.map((t) => [t.name, t.count])).toEqual([["Gong", 2], ["Figma", 1]]);
  });
});

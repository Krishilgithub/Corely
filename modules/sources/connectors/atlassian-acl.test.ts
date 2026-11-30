import { describe, expect, it, vi } from "vitest";
import { GroupMembers, readersOf, isWide, combineLayers, ownerOnly, accessFingerprint, isPerson, type AtlassianUser } from "./atlassian-acl";

const u = (accountId: string, email?: string): AtlassianUser => ({ accountId, email: email ?? null, accountType: "atlassian" });

describe("Atlassian ACL mapping", () => {
  it("expands groups once per run and leaves groups over the cap unexpanded", async () => {
    const fetchMembers = vi.fn(async (groupId: string, max: number) => (groupId === "big" ? null : groupId === "eng" ? [u("a"), u("b", "B@Acme.test")].slice(0, max) : []));
    const groups = new GroupMembers(fetchMembers, 10);
    const one = await readersOf({ users: [u("c")], groupIds: ["eng", "big", "eng"] }, groups);
    const two = await readersOf({ groupIds: ["eng"] }, groups);
    expect(fetchMembers).toHaveBeenCalledTimes(2); // eng + big, cached afterwards
    expect([...one.users.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(one.groups).toEqual(["eng", "big"]);
    expect(one.unexpandedGroups).toEqual(["big"]);
    expect(two.users.size).toBe(2);
  });

  it("treats an unreadable group as unexpanded, never as everyone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const groups = new GroupMembers(async () => {
      throw new Error("403");
    });
    const r = await readersOf({ groupIds: ["secret"] }, groups);
    expect(r.users.size).toBe(0);
    expect(r.unexpandedGroups).toEqual(["secret"]);
    expect(combineLayers([r])).toEqual({ mode: "restricted", principals: [{ type: "external_group", provider: "atlassian", id: "secret" }] });
    warn.mockRestore();
  });

  it("filters out apps, deactivated users and blank ids", () => {
    expect(isPerson({ accountId: "x", accountType: "app" })).toBe(false);
    expect(isPerson({ accountId: "x", active: false })).toBe(false);
    expect(isPerson({ accountId: "" })).toBe(false);
    expect(isPerson({ accountId: "x" })).toBe(true);
  });

  it("calls a top layer company-wide when it is over the cap or has an unexpanded group", async () => {
    const groups = new GroupMembers(async () => null);
    expect(isWide(await readersOf({ users: [u("a"), u("b"), u("c")] }, groups), 2)).toBe(true);
    expect(isWide(await readersOf({ users: [u("a")], groupIds: ["huge"] }, groups), 100)).toBe(true);
    expect(isWide(await readersOf({ users: [u("a"), u("b")] }, groups), 2)).toBe(false);
  });

  it("maps one layer to accounts, emails and groups, and intersects several layers", async () => {
    const groups = new GroupMembers(async () => [u("a", "a@acme.test"), u("b")]);
    const space = await readersOf({ groupIds: ["g1"], users: [u("c")] }, groups);
    const page = await readersOf({ users: [u("b"), u("c"), u("z")] }, groups);

    const single = combineLayers([space], "owner");
    expect(single.mode).toBe("restricted");
    expect(single.principals).toEqual(
      expect.arrayContaining([
        { type: "external_user", provider: "atlassian", id: "a" },
        { type: "email", id: "a@acme.test" },
        { type: "external_user", provider: "atlassian", id: "b" },
        { type: "external_user", provider: "atlassian", id: "c" },
        { type: "external_group", provider: "atlassian", id: "g1" },
        { type: "external_user", provider: "atlassian", id: "owner" },
      ])
    );

    const both = combineLayers([space, page]);
    const ids = both.principals!.map(p => `${p.type}:${p.id}`).sort();
    expect(ids).toEqual(["external_user:b", "external_user:c"]); // z is not in the space, a not on the page; no groups
  });

  it("is `source` without restricted layers; owner-only keeps just the owner", () => {
    expect(combineLayers([])).toEqual({ mode: "source" });
    expect(ownerOnly("me")).toEqual({ mode: "restricted", principals: [{ type: "external_user", provider: "atlassian", id: "me" }] });
    expect(ownerOnly(null)).toEqual({ mode: "restricted", principals: [] });
  });

  it("fingerprints access independent of order", () => {
    const a = accessFingerprint({ mode: "restricted", principals: [{ type: "email", id: "x@a.test" }, { type: "external_user", provider: "atlassian", id: "1" }] });
    const b = accessFingerprint({ mode: "restricted", principals: [{ type: "external_user", provider: "atlassian", id: "1" }, { type: "email", id: "x@a.test" }] });
    expect(a).toBe(b);
    expect(accessFingerprint({ mode: "source" })).not.toBe(a);
  });
});

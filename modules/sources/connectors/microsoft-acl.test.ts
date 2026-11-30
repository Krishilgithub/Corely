import { describe, expect, it, vi } from "vitest";
import { GraphClient } from "./microsoft-graph";
import { createFetchRouter, json } from "./microsoft-test-harness";
import { emailFromLoginName, GroupExpander, isEveryoneClaim, permissionsToAccess, type GraphPermission } from "./microsoft-acl";

const ctx = { ownerEmail: "Owner@Contoso.com", ownerId: "owner-oid" };
const principalsOf = (perms: GraphPermission[]) => {
  const { access } = permissionsToAccess(perms, ctx);
  return access.mode === "restricted" ? access.principals : access.mode;
};

describe("OneDrive/SharePoint permissions → principals", () => {
  it("an unshared personal file is restricted to its owner", () => {
    expect(principalsOf([{ roles: ["owner"], grantedToV2: { user: { id: "owner-oid", email: "owner@contoso.com" } } }])).toEqual([
      { type: "external_user", id: "owner-oid", provider: "microsoft" },
      { type: "email", id: "owner@contoso.com" },
    ]);
  });

  it("maps users by Entra id and email, invitations and SharePoint site users by email", () => {
    const principals = principalsOf([
      { roles: ["write"], grantedToV2: { user: { id: "ana-oid", email: "Ana@Contoso.com" } } },
      { roles: ["read"], link: { scope: "users", type: "view" }, grantedToIdentitiesV2: [{ user: { id: "ben-oid" } }, { siteUser: { loginName: "i:0#.f|membership|cara@contoso.com" } }] },
      { roles: ["read"], invitation: { email: "guest@partner.test" } },
    ]);
    expect(principals).toEqual(
      expect.arrayContaining([
        { type: "external_user", id: "ana-oid", provider: "microsoft" },
        { type: "email", id: "ana@contoso.com" },
        { type: "external_user", id: "ben-oid", provider: "microsoft" },
        { type: "email", id: "cara@contoso.com" },
        { type: "email", id: "guest@partner.test" },
      ])
    );
  });

  it("anyone links make the file public; organization links map to the owner's domain", () => {
    expect(permissionsToAccess([{ link: { scope: "anonymous", type: "view" } }], ctx).access).toEqual({ mode: "public" });
    expect(principalsOf([{ link: { scope: "organization", type: "view" } }])).toContainEqual({ type: "domain", id: "contoso.com" });
  });

  it("groups become external_group principals (and are reported for expansion); 'Everyone' claims map to the domain", () => {
    const mapped = permissionsToAccess(
      [
        { grantedToV2: { group: { id: "grp-1", displayName: "Finance" } } },
        { grantedToV2: { siteGroup: { id: "3", loginName: "Atlas Members" } } },
        { grantedToV2: { siteUser: { loginName: "c:0-.f|rolemanager|spo-grid-all-users/tenant-guid" } } },
      ],
      ctx
    );
    expect(mapped.groupIds).toEqual(["grp-1"]);
    expect(mapped.access.principals).toEqual(
      expect.arrayContaining([
        { type: "external_group", id: "grp-1", provider: "microsoft" },
        { type: "external_group", id: "sharepoint:Atlas Members", provider: "microsoft" },
        { type: "domain", id: "contoso.com" },
      ])
    );
  });

  it("parses claims login names", () => {
    expect(emailFromLoginName("i:0#.f|membership|dee@contoso.com")).toBe("dee@contoso.com");
    expect(emailFromLoginName("SHAREPOINT\\system")).toBeNull();
    expect(isEveryoneClaim("c:0(.s|true")).toBe(true);
  });

  it("expands group members when allowed and keeps the group principal when not", async () => {
    const r = createFetchRouter()
      .on("GET", "/groups/grp-1/transitiveMembers", { value: [{ id: "m1", mail: "M1@contoso.com" }, { id: "m2" }] })
      .on("GET", "/groups/grp-2/transitiveMembers", () => json({ error: { code: "Authorization_RequestDenied" } }, 403));
    const expander = new GroupExpander(new GraphClient({ getToken: async () => "t", fetch: r.fetch, sleep: async () => undefined }));
    const expanded = await expander.expand(permissionsToAccess([{ grantedToV2: { group: { id: "grp-1" } } }], ctx));
    expect(expanded.principals).toEqual(expect.arrayContaining([{ type: "external_user", id: "m1", provider: "microsoft" }, { type: "email", id: "m1@contoso.com" }, { type: "external_user", id: "m2", provider: "microsoft" }]));
    const denied = await expander.expand(permissionsToAccess([{ grantedToV2: { group: { id: "grp-2" } } }], ctx));
    expect(denied.principals).toContainEqual({ type: "external_group", id: "grp-2", provider: "microsoft" });
    expect(expander.wasDenied).toBe(true);
  });

  it("with a store, writes each group's members once per run and leaves only the group principal on the document", async () => {
    const r = createFetchRouter()
      .on("GET", "/groups/grp-1/transitiveMembers", { value: [{ id: "m1", mail: "M1@contoso.com" }, { id: "m2" }] })
      .on("GET", "/groups/grp-gone/transitiveMembers", () => json({ error: { code: "Request_ResourceNotFound" } }, 404))
      .on("GET", "/groups/grp-2/transitiveMembers", () => json({ error: { code: "Authorization_RequestDenied" } }, 403));
    const save = vi.fn(async () => {});
    const expander = new GroupExpander(new GraphClient({ getToken: async () => "t", fetch: r.fetch, sleep: async () => undefined }), 5000, {
      workspaceId: "ws-1",
      save,
    });
    const mapped = permissionsToAccess([{ grantedToV2: { group: { id: "grp-1" } } }], ctx);
    const access = await expander.expand(mapped);
    await expander.expand(mapped); // second file shared with the same group: no second read or write
    expect(access.principals).toContainEqual({ type: "external_group", id: "grp-1", provider: "microsoft" });
    expect(access.principals).not.toContainEqual({ type: "external_user", id: "m1", provider: "microsoft" });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("ws-1", "grp-1", [
      { type: "external_user", id: "m1", provider: "microsoft" },
      { type: "email", id: "m1@contoso.com" },
      { type: "external_user", id: "m2", provider: "microsoft" },
    ]);

    // A deleted group has no members (its rows are cleared); an unreadable one is left alone.
    await expander.expand(permissionsToAccess([{ grantedToV2: { group: { id: "grp-gone" } } }], ctx));
    expect(save).toHaveBeenLastCalledWith("ws-1", "grp-gone", []);
    await expander.expand(permissionsToAccess([{ grantedToV2: { group: { id: "grp-2" } } }], ctx));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("falls back to listing members on the document when the store can't be written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = createFetchRouter().on("GET", "/groups/grp-1/transitiveMembers", { value: [{ id: "m1" }] });
    const expander = new GroupExpander(new GraphClient({ getToken: async () => "t", fetch: r.fetch, sleep: async () => undefined }), 5000, {
      workspaceId: "ws-1",
      save: async () => {
        throw new Error("db down");
      },
    });
    const access = await expander.expand(permissionsToAccess([{ grantedToV2: { group: { id: "grp-1" } } }], ctx));
    expect(access.principals).toContainEqual({ type: "external_user", id: "m1", provider: "microsoft" });
  });
});

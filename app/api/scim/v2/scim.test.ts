/**
 * SCIM 2.0: bearer-token auth (missing, wrong, revoked, other workspace), Users CRUD with filters,
 * paging and PATCH (Okta and Entra shapes; active=false deactivates and revokes sessions),
 * Groups ↔ Teams CRUD with member changes.
 * DB test: run against corely_test.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "crypto";
import { describeDb } from "@/lib/test-utils";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }) }));

const { prisma } = await import("@/lib/db");
const { sha256 } = await import("@/lib/rate-limit");
const { createSession, validateSession } = await import("@/lib/session");
const users = await import("./Users/route");
const user = await import("./Users/[id]/route");
const groups = await import("./Groups/route");
const group = await import("./Groups/[id]/route");
const spc = await import("./ServiceProviderConfig/route");
const schemas = await import("./Schemas/route");
const types = await import("./ResourceTypes/route");

const tag = randomUUID().slice(0, 8);
let ws = "";
let otherWs = "";
let token = "";
let otherToken = "";
let revokedToken = "";
const email = (k: string) => `b5-scim-${k}-${tag}@acme-${tag}.test`;

function req(path: string, method = "GET", body?: unknown, bearer: string | null = token) {
  return new Request(`http://localhost/api/scim/v2${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/scim+json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), "x-forwarded-for": "192.0.2.10" },
  });
}
const p = (id: string) => ({ params: Promise.resolve({ id }) });
type Json = Record<string, unknown> & { Resources?: Record<string, unknown>[] };
const body = async (res: Response) => (await res.json()) as Json;

async function newToken(workspaceId: string, revoked = false) {
  const t = `scim_${randomBytes(24).toString("base64url")}`;
  await prisma.scimToken.create({ data: { workspaceId, name: "test", tokenHash: sha256(t), revokedAt: revoked ? new Date() : null } });
  return t;
}

describeDb("SCIM 2.0", () => {
  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `B5 scim ${tag}`, slug: `b5-scim-${tag}` } })).id;
    otherWs = (await prisma.workspace.create({ data: { name: `B5 scim other ${tag}`, slug: `b5-scim-o-${tag}` } })).id;
    await prisma.workspaceRole.createMany({
      data: [
        { workspaceId: ws, name: "Admin", permissions: ["teams:manage"] },
        { workspaceId: ws, name: "Viewer", permissions: ["memory:read"] },
      ],
    });
    token = await newToken(ws);
    otherToken = await newToken(otherWs);
    revokedToken = await newToken(ws, true);
    // Someone already in the workspace so it always has a member manager.
    const admin = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: ws, name: "Admin" } });
    await prisma.user.create({ data: { email: email("owner"), workspaceId: ws, roleId: admin.id, memberships: { create: { workspaceId: ws, roleId: admin.id } } } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [ws, otherWs] } } });
  });

  it("refuses requests without a valid, unrevoked token", async () => {
    expect((await users.GET(req("/Users", "GET", undefined, null))).status).toBe(401);
    expect((await users.GET(req("/Users", "GET", undefined, "scim_wrong"))).status).toBe(401);
    expect((await users.GET(req("/Users", "GET", undefined, revokedToken))).status).toBe(401);
    expect((await spc.GET(req("/ServiceProviderConfig", "GET", undefined, null))).status).toBe(401);
    const err = await body(await users.GET(req("/Users", "GET", undefined, null)));
    expect(err.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);
  });

  it("serves the discovery documents", async () => {
    expect((await body(await spc.GET(req("/ServiceProviderConfig")))).patch).toEqual({ supported: true });
    expect((await body(await schemas.GET(req("/Schemas")))).totalResults).toBe(2);
    expect((await body(await types.GET(req("/ResourceTypes")))).totalResults).toBe(2);
  });

  let aliceId = "";

  it("creates a user with the default role, then refuses a duplicate", async () => {
    const res = await users.POST(
      req("/Users", "POST", {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: email("alice"),
        name: { givenName: "Alice", familyName: "Archer" },
        emails: [{ value: email("alice"), primary: true, type: "work" }],
        externalId: "00u-alice",
        active: true,
      })
    );
    expect(res.status).toBe(201);
    const created = await body(res);
    aliceId = created.id as string;
    expect(created).toMatchObject({ userName: email("alice"), active: true, externalId: "00u-alice", displayName: "Alice Archer" });
    const m = await prisma.membership.findUniqueOrThrow({ where: { userId_workspaceId: { userId: aliceId, workspaceId: ws } }, include: { role: true } });
    expect(m.role?.name).toBe("Viewer");
    const dup = await users.POST(req("/Users", "POST", { userName: email("alice") }));
    expect(dup.status).toBe(409);
    expect((await body(dup)).scimType).toBe("uniqueness");
  });

  it("filters by userName and externalId, pages, and scopes to the token's workspace", async () => {
    await users.POST(req("/Users", "POST", { userName: email("bob"), displayName: "Bob" }));
    const byName = await body(await users.GET(req(`/Users?filter=${encodeURIComponent(`userName eq "${email("alice").toUpperCase()}"`)}`)));
    expect(byName.totalResults).toBe(1);
    expect(byName.Resources![0].id).toBe(aliceId);
    const byExt = await body(await users.GET(req(`/Users?filter=${encodeURIComponent('externalId eq "00u-alice"')}`)));
    expect(byExt.totalResults).toBe(1);
    const page = await body(await users.GET(req("/Users?startIndex=2&count=1")));
    expect(page.totalResults).toBe(3);
    expect(page.itemsPerPage).toBe(1);
    expect(page.startIndex).toBe(2);
    expect((await users.GET(req(`/Users?filter=${encodeURIComponent('title co "x"')}`))).status).toBe(400);
    // Another workspace's token sees none of them and can't read Alice.
    expect((await body(await users.GET(req("/Users", "GET", undefined, otherToken)))).totalResults).toBe(0);
    expect((await user.GET(req(`/Users/${aliceId}`, "GET", undefined, otherToken), p(aliceId))).status).toBe(404);
  });

  it("PATCH active=false (Entra shape) deactivates and revokes sessions; Okta shape reactivates", async () => {
    const { token: session } = await createSession({ id: aliceId, email: email("alice"), workspaceId: ws });
    expect(await validateSession(session)).not.toBeNull();
    const off = await user.PATCH(
      req(`/Users/${aliceId}`, "PATCH", { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Replace", path: "active", value: "False" }] }),
      p(aliceId)
    );
    expect(off.status).toBe(200);
    expect((await body(off)).active).toBe(false);
    expect(await validateSession(session)).toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: aliceId } })).status).toBe("deactivated");

    const on = await user.PATCH(req(`/Users/${aliceId}`, "PATCH", { Operations: [{ op: "replace", value: { active: true, displayName: "Alice A." } }] }), p(aliceId));
    expect(await body(on)).toMatchObject({ active: true, displayName: "Alice A." });
  });

  it("PUT replaces attributes; email changes need a verified domain", async () => {
    const res = await user.PUT(req(`/Users/${aliceId}`, "PUT", { userName: email("alice"), name: { givenName: "Alicia", familyName: "Archer" }, active: true }), p(aliceId));
    expect((await body(res)).displayName).toBe("Alicia Archer");
    const move = await user.PUT(req(`/Users/${aliceId}`, "PUT", { userName: `alice-${tag}@elsewhere.test`, active: true }), p(aliceId));
    expect(move.status).toBe(400);
  });

  let groupId = "";

  it("creates a group (team) with members and changes them with PATCH", async () => {
    const bob = await prisma.user.findFirstOrThrow({ where: { email: email("bob") } });
    const res = await groups.POST(req("/Groups", "POST", { displayName: `Eng ${tag}`, externalId: "00g-eng", members: [{ value: aliceId }] }));
    expect(res.status).toBe(201);
    const g = await body(res);
    groupId = g.id as string;
    expect((g.members as unknown[]).length).toBe(1);
    const team = await prisma.team.findUniqueOrThrow({ where: { id: groupId } });
    expect(team).toMatchObject({ workspaceId: ws, externalId: "00g-eng", members: 1 });

    // Okta: add with [{ value }]; Entra: remove with a members[value eq "…"] path.
    await group.PATCH(req(`/Groups/${groupId}`, "PATCH", { Operations: [{ op: "add", path: "members", value: [{ value: bob.id }] }] }), p(groupId));
    expect((await prisma.team.findUniqueOrThrow({ where: { id: groupId } })).members).toBe(2);
    await group.PATCH(req(`/Groups/${groupId}`, "PATCH", { Operations: [{ op: "Remove", path: `members[value eq "${aliceId}"]` }, { op: "replace", path: "displayName", value: `Engineering ${tag}` }] }), p(groupId));
    const after = await body(await group.GET(req(`/Groups/${groupId}`), p(groupId)));
    expect(after.displayName).toBe(`Engineering ${tag}`);
    expect((after.members as { value: string }[]).map((m) => m.value)).toEqual([bob.id]);

    // The user's groups show up on the user.
    expect(((await body(await user.GET(req(`/Users/${bob.id}`), p(bob.id)))).groups as { value: string }[])[0].value).toBe(groupId);

    // Members must be in the workspace.
    const outsider = await prisma.user.create({ data: { email: email("outsider"), workspaceId: otherWs, memberships: { create: { workspaceId: otherWs } } } });
    const bad = await group.PATCH(req(`/Groups/${groupId}`, "PATCH", { Operations: [{ op: "add", path: "members", value: [{ value: outsider.id }] }] }), p(groupId));
    expect(bad.status).toBe(400);

    const filtered = await body(await groups.GET(req(`/Groups?filter=${encodeURIComponent(`displayName eq "Engineering ${tag}"`)}`)));
    expect(filtered.totalResults).toBe(1);
    expect((await body(await groups.GET(req("/Groups", "GET", undefined, otherToken)))).totalResults).toBe(0);
  });

  it("PUT replaces the member list, DELETE removes the team", async () => {
    await group.PUT(req(`/Groups/${groupId}`, "PUT", { displayName: `Eng ${tag}`, members: [{ value: aliceId }] }), p(groupId));
    const g = await body(await group.GET(req(`/Groups/${groupId}`), p(groupId)));
    expect((g.members as { value: string }[]).map((m) => m.value)).toEqual([aliceId]);
    expect((await group.DELETE(req(`/Groups/${groupId}`, "DELETE", undefined, otherToken), p(groupId))).status).toBe(404);
    expect((await group.DELETE(req(`/Groups/${groupId}`, "DELETE"), p(groupId))).status).toBe(204);
    expect(await prisma.team.findUnique({ where: { id: groupId } })).toBeNull();
  });

  it("DELETE /Users/:id takes the person out of the workspace", async () => {
    expect((await user.DELETE(req(`/Users/${aliceId}`, "DELETE"), p(aliceId))).status).toBe(204);
    expect((await user.GET(req(`/Users/${aliceId}`), p(aliceId))).status).toBe(404);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    expect(u.status).toBe("deactivated"); // it was her only workspace
    const audit = await prisma.auditLog.count({ where: { workspaceId: ws, action: { startsWith: "scim." } } });
    expect(audit).toBeGreaterThan(3);
  });
});

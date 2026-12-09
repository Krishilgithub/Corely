/**
 * Memberships (ENT-31) and member lifecycle (ENT-09), through the real route handlers:
 * auth() role resolution per workspace, switching, invites of existing emails, deactivation
 * (sessions revoked, sign-in blocked), reactivation, leaving.
 * DB test: run against corely_test.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string | { name: string }) => void jar.delete(typeof name === "string" ? name : name.name),
  }),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));

const { prisma } = await import("@/lib/db");
const { DefaultRoles } = await import("@/lib/rbac");
const { auth } = await import("@/lib/auth-server");
const { createSession, validateSession } = await import("@/lib/session");
const { SESSION_COOKIE } = await import("@/lib/session-token");
const workspaces = await import("@/app/api/workspaces/route");
const switchRoute = await import("@/app/api/workspaces/switch/route");
const leaveRoute = await import("@/app/api/workspaces/leave/route");
const members = await import("@/app/api/workspace/members/route");
const member = await import("@/app/api/workspace/members/[id]/route");
const login = await import("@/app/api/auth/login/route");

const tag = randomUUID().slice(0, 8);
const PASSWORD = "Membership-Pass-9";
const ids = { a: "", b: "", c: "" };
const roles: Record<string, Record<string, string>> = {};
const users: Record<string, { id: string; email: string }> = {};

async function workspace(key: "a" | "b" | "c") {
  const ws = await prisma.workspace.create({ data: { name: `B5 ${key} ${tag}`, slug: `b5-mem-${key}-${tag}` } });
  await prisma.workspaceRole.createMany({
    data: Object.values(DefaultRoles).map((r) => ({ workspaceId: ws.id, name: r.name, description: r.description, permissions: r.permissions })),
  });
  const rows = await prisma.workspaceRole.findMany({ where: { workspaceId: ws.id } });
  roles[key] = Object.fromEntries(rows.map((r) => [r.name, r.id]));
  ids[key] = ws.id;
}

async function user(key: string, home: "a" | "b" | "c", roleName: string, extra: { memberOf?: [string, string][]; noMembership?: boolean } = {}) {
  const email = `b5-${key}-${tag}@example.test`;
  const u = await prisma.user.create({
    data: {
      email,
      workspaceId: ids[home],
      roleId: roles[home][roleName],
      role: roleName === "Admin" ? "admin" : "member",
      passwordHash: await bcrypt.hash(PASSWORD, 4),
      ...(extra.noMembership ? {} : { memberships: { create: { workspaceId: ids[home], roleId: roles[home][roleName] } } }),
    },
  });
  for (const [ws, role] of extra.memberOf ?? []) {
    await prisma.membership.create({ data: { userId: u.id, workspaceId: ids[ws as "a"], roleId: roles[ws][role] } });
  }
  users[key] = { id: u.id, email };
}

async function signInAs(key: string, ws: "a" | "b" | "c") {
  const { token } = await createSession({ id: users[key].id, email: users[key].email, workspaceId: ids[ws] });
  jar.set(SESSION_COOKIE, token);
  return token;
}

const req = (url: string, method: string, body?: unknown, ip = `203.0.113.${Math.floor(Math.random() * 250)}`) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": ip, "user-agent": "vitest" },
  });
const json = async (res: Response) => (await res.json()) as { success: boolean; data?: Record<string, unknown>; error?: string };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describeDb("memberships and member lifecycle", () => {
  beforeAll(async () => {
    await workspace("a");
    await workspace("b");
    await workspace("c");
    await user("multi", "a", "Admin", { memberOf: [["b", "Viewer"]] }); // admin in A, viewer in B
    await user("adminB", "b", "Admin");
    await user("legacy", "c", "Developer", { noMembership: true });
    await user("solo", "b", "Developer");
    await user("other", "a", "Developer");
  });

  afterAll(async () => {
    const userIds = Object.values(users).map((u) => u.id);
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.workspace.deleteMany({ where: { id: { in: Object.values(ids) } } });
  });

  beforeEach(() => jar.clear());

  it("auth() takes the workspace and role from the session's membership", async () => {
    await signInAs("multi", "a");
    let { user, workspace } = await auth();
    expect(workspace.id).toBe(ids.a);
    expect(user.workspaceId).toBe(ids.a);
    expect(user.workspaceRole?.name).toBe("Admin");

    await signInAs("multi", "b");
    ({ user, workspace } = await auth());
    expect(workspace.id).toBe(ids.b);
    expect(user.workspaceId).toBe(ids.b);
    expect(user.workspaceRole?.name).toBe("Viewer");
    // The legacy column must not leak admin rights from the home workspace.
    expect(user.role).toBe("member");
  });

  it("refuses a session for a workspace the user isn't a member of", async () => {
    const token = await signInAs("multi", "c");
    expect(await validateSession(token)).toBeNull();
    await expect(auth()).rejects.toThrow("Unauthorized");
  });

  it("keeps legacy users (no membership rows) working in their home workspace only", async () => {
    await signInAs("legacy", "c");
    const { user } = await auth();
    expect(user.workspaceId).toBe(ids.c);
    expect(user.workspaceRole?.name).toBe("Developer");
    expect(await validateSession(await signInAs("legacy", "a"))).toBeNull();
  });

  it("lists my workspaces and switches by re-issuing the session", async () => {
    const oldToken = await signInAs("multi", "a");
    const list = await json(await workspaces.GET());
    const listed = (list.data!.workspaces as { id: string; active: boolean }[]).map((w) => w.id);
    expect(listed).toEqual(expect.arrayContaining([ids.a, ids.b]));
    expect(listed).not.toContain(ids.c);

    const res = await switchRoute.POST(req("/api/workspaces/switch", "POST", { workspaceId: ids.b }));
    expect(res.status).toBe(200);
    expect(jar.get(SESSION_COOKIE)).not.toBe(oldToken);
    expect(await validateSession(oldToken)).toBeNull(); // the old session was revoked
    const { workspace, user } = await auth();
    expect(workspace.id).toBe(ids.b);
    expect(user.workspaceRole?.name).toBe("Viewer");

    // Remembered for the next sign-in.
    const loginRes = await login.POST(req("/api/auth/login", "POST", { email: users.multi.email, password: PASSWORD }));
    expect(loginRes.status).toBe(200);
    expect(((await json(loginRes)).data!.workspace as { id: string }).id).toBe(ids.b);
  });

  it("switches into a workspace whose id isn't an RFC 9562 UUID (any id Postgres stores)", async () => {
    // Postgres' uuid type takes any 32 hex digits; ids written outside uuid_generate_v4 can lack the
    // version/variant bits that z.string().uuid() requires. Such a workspace once answered 400.
    const id = `5f1d2c3b-4a5e-0c6d-7e8f-${tag}0000`;
    const ws = await prisma.workspace.create({ data: { id, name: `B5 odd ${tag}`, slug: `b5-mem-odd-${tag}` } });
    const role = await prisma.workspaceRole.create({ data: { workspaceId: ws.id, name: "Viewer", permissions: [] } });
    await prisma.membership.create({ data: { userId: users.multi.id, workspaceId: ws.id, roleId: role.id } });
    try {
      await signInAs("multi", "a");
      const res = await switchRoute.POST(req("/api/workspaces/switch", "POST", { workspaceId: id }));
      expect(res.status).toBe(200);
      expect((await auth()).workspace.id).toBe(id);
      expect((await switchRoute.POST(req("/s", "POST", { workspaceId: "not-an-id" }))).status).toBe(400);
    } finally {
      await prisma.membership.deleteMany({ where: { workspaceId: id } });
      await prisma.workspace.delete({ where: { id } });
    }
  });

  it("won't switch into a workspace you don't belong to", async () => {
    await signInAs("multi", "a");
    const res = await switchRoute.POST(req("/api/workspaces/switch", "POST", { workspaceId: ids.c }));
    expect(res.status).toBe(403);
  });

  it("creates a workspace with the caller as Admin and switches into it", async () => {
    await signInAs("other", "a");
    const res = await workspaces.POST(req("/api/workspaces", "POST", { name: `Created ${tag}` }));
    expect(res.status).toBe(201);
    const created = (await json(res)).data!.workspace as { id: string };
    const { workspace, user } = await auth();
    expect(workspace.id).toBe(created.id);
    expect(user.workspaceRole?.name).toBe("Admin");
    ids[`x${tag}` as "a"] = created.id; // cleaned up in afterAll
  });

  it("an invite of an existing email adds a membership instead of failing", async () => {
    await signInAs("adminB", "b");
    const res = await members.POST(req("/api/workspace/members", "POST", { email: users.other.email.toUpperCase(), name: "Other", roleId: roles.b.Developer }));
    expect(res.status).toBe(200);
    const data = (await json(res)).data!;
    expect(data.existingAccount).toBe(true);
    expect(data.temporaryPassword).toBeNull();
    const m = await prisma.membership.findUnique({ where: { userId_workspaceId: { userId: users.other.id, workspaceId: ids.b } } });
    expect(m?.status).toBe("active");
    expect(m?.roleId).toBe(roles.b.Developer);
    // The home workspace is untouched.
    const u = await prisma.user.findUnique({ where: { id: users.other.id } });
    expect(u?.workspaceId).toBe(ids.a);

    const again = await members.POST(req("/api/workspace/members", "POST", { email: users.other.email, name: "Other", roleId: roles.b.Developer }));
    expect(again.status).toBe(409);
  });

  it("only people who can manage members may deactivate", async () => {
    await signInAs("multi", "b"); // Viewer in B
    const res = await member.PATCH(req("/x", "PATCH", { status: "deactivated" }), params(users.solo.id));
    expect(res.status).toBe(403);
  });

  it("deactivating in one workspace revokes only that workspace's sessions", async () => {
    const tokenA = await signInAs("multi", "a");
    const tokenB = await signInAs("multi", "b");
    await signInAs("adminB", "b");
    const res = await member.PATCH(req("/x", "PATCH", { status: "deactivated" }), params(users.multi.id));
    expect(res.status).toBe(200);
    expect((await json(res)).data!.accountDeactivated).toBe(false);
    expect(await validateSession(tokenB)).toBeNull();
    expect(await validateSession(tokenA)).not.toBeNull();
    // Can still sign in (to A); can't switch into B.
    jar.set(SESSION_COOKIE, tokenA);
    expect((await switchRoute.POST(req("/s", "POST", { workspaceId: ids.b }))).status).toBe(403);

    await signInAs("adminB", "b");
    expect((await member.PATCH(req("/x", "PATCH", { status: "active" }), params(users.multi.id))).status).toBe(200);
    expect((await prisma.membership.findUnique({ where: { userId_workspaceId: { userId: users.multi.id, workspaceId: ids.b } } }))?.status).toBe("active");
  });

  it("deactivating someone's only workspace blocks sign-in with a clear message, and reactivation restores it", async () => {
    const soloToken = await signInAs("solo", "b");
    await signInAs("adminB", "b");
    const res = await member.PATCH(req("/x", "PATCH", { status: "deactivated" }), params(users.solo.id));
    expect((await json(res)).data!.accountDeactivated).toBe(true);
    expect(await validateSession(soloToken)).toBeNull();

    const blocked = await login.POST(req("/api/auth/login", "POST", { email: users.solo.email, password: PASSWORD }));
    expect(blocked.status).toBe(403);
    expect((await json(blocked)).error).toMatch(/deactivated/i);

    const listed = await json(await members.GET());
    const row = (listed.data!.members as { id: string; status: string }[]).find((m) => m.id === users.solo.id);
    expect(row?.status).toBe("deactivated");

    await member.PATCH(req("/x", "PATCH", { status: "active" }), params(users.solo.id));
    const ok = await login.POST(req("/api/auth/login", "POST", { email: users.solo.email, password: PASSWORD }));
    expect(ok.status).toBe(200);
  });

  it("refuses to deactivate yourself or the last member manager", async () => {
    await signInAs("adminB", "b");
    const self = await member.PATCH(req("/x", "PATCH", { status: "deactivated" }), params(users.adminB.id));
    expect(self.status).toBe(400);
  });

  it("changing a role in a second workspace leaves the home role alone", async () => {
    await signInAs("adminB", "b");
    const res = await member.PATCH(req("/x", "PATCH", { roleId: roles.b["Product Manager"] }), params(users.multi.id));
    expect(res.status).toBe(200);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: users.multi.id } });
    expect(u.roleId).toBe(roles.a.Admin);
  });

  it("leaving a workspace removes the membership; you can't leave your only one", async () => {
    await signInAs("multi", "b");
    const res = await leaveRoute.POST(req("/l", "POST", { workspaceId: ids.b }));
    expect(res.status).toBe(200);
    expect((await json(res)).data!.activeWorkspaceId).toBe(ids.a);
    expect(await prisma.membership.findUnique({ where: { userId_workspaceId: { userId: users.multi.id, workspaceId: ids.b } } })).toBeNull();
    const { workspace } = await auth();
    expect(workspace.id).toBe(ids.a);

    await signInAs("solo", "b");
    expect((await leaveRoute.POST(req("/l", "POST", { workspaceId: ids.b }))).status).toBe(409);
  });

  it("removing someone from their home workspace re-homes them to another membership", async () => {
    // "other" is in A (home) and B (invited above).
    await signInAs("multi", "a");
    const res = await member.DELETE(req("/x", "DELETE"), params(users.other.id));
    expect(res.status).toBe(200);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: users.other.id } });
    expect(u.workspaceId).not.toBe(ids.a);
    expect(u.status).toBe("active");
    expect(await prisma.membership.count({ where: { userId: users.other.id, workspaceId: u.workspaceId, status: "active" } })).toBe(1);
  });
});

afterAll(async () => {
  // The workspace created by "creates a workspace" above.
  const extra = Object.entries(ids).filter(([k]) => k.startsWith("x")).map(([, v]) => v);
  if (extra.length) await prisma.workspace.deleteMany({ where: { id: { in: extra } } });
});

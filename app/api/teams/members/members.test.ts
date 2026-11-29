import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { escapeHtml, inviteEmailHtml } from "./invite-email";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
const sent = vi.hoisted(() => ({ html: [] as string[] }));
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn(async (_to: string, _subject: string, html: string) => {
    sent.html.push(html);
    return { success: true };
  }),
}));

const { POST: invite } = await import("./route");

const post = (body: unknown) => new NextRequest("http://test/api/teams/members", { method: "POST", body: JSON.stringify(body) });

describe("invite email", () => {
  it("escapes everything a person typed", () => {
    const html = inviteEmailHtml({ name: `<img src=x onerror="alert(1)">`, temporaryPassword: "abc", loginUrl: "https://corely.test/login" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(escapeHtml(`'"&<>`)).toBe("&#39;&quot;&amp;&lt;&gt;");
  });
});

describeDb("POST /api/teams/members (DB)", () => {
  let fx: AccessFixture;
  let other: AccessFixture;
  let ownTeam: string;
  let foreignTeam: string;

  const team = (workspaceId: string, name: string) =>
    prisma.team.create({
      data: { workspaceId, name, icon: "Users", iconBg: "", iconColor: "", healthColor: "", collab: "", knowColor: "", focus: "", focusBg: "", focusColor: "" },
    });

  beforeAll(async () => {
    fx = await createAccessFixture();
    other = await createAccessFixture();
    ownTeam = (await team(fx.workspace.id, "Own team")).id;
    foreignTeam = (await team(other.workspace.id, "Foreign team")).id;
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  const email = (k: string) => `invite-${k}-${fx.workspace.slug}@example.test`;

  it("needs teams:manage", async () => {
    actAs(fx.users.dev);
    const res = await invite(post({ email: email("dev"), name: "X", roleId: fx.roles.viewerRole.id }));
    expect(res.status).toBe(403);
  });

  it("refuses team ids from another workspace and creates nobody (IDOR)", async () => {
    actAs(fx.users.admin);
    const res = await invite(post({ email: email("idor"), name: "Mallory", roleId: fx.roles.viewerRole.id, teamIds: [ownTeam, foreignTeam] }));
    expect(res.status).toBe(400);
    expect(await prisma.user.findFirst({ where: { email: email("idor") } })).toBeNull();
    const foreign = await prisma.team.findUniqueOrThrow({ where: { id: foreignTeam }, include: { users: true } });
    expect(foreign.users).toHaveLength(0);
  });

  it("refuses a role from another workspace", async () => {
    actAs(fx.users.admin);
    const res = await invite(post({ email: email("role"), name: "R", roleId: other.roles.adminRole.id }));
    expect(res.status).toBe(400);
  });

  it("invites into own-workspace teams and escapes the name in the email", async () => {
    actAs(fx.users.admin);
    sent.html.length = 0;
    const res = await invite(post({ email: email("ok"), name: "<b>Eve</b>", roleId: fx.roles.viewerRole.id, teamIds: [ownTeam] }));
    expect(res.status).toBe(200);
    const created = await prisma.user.findFirstOrThrow({ where: { email: email("ok") }, include: { teams: true } });
    expect(created.workspaceId).toBe(fx.workspace.id);
    expect(created.teams.map((t) => t.id)).toEqual([ownTeam]);
    expect(sent.html[0]).toContain("&lt;b&gt;Eve&lt;/b&gt;");
    expect(sent.html[0]).not.toContain("<b>Eve</b>");
  });
});

/** Password change: the audit entry goes through logAudit, so it joins the workspace's hash chain (DB). */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { describeDb } from "@/lib/test-utils";

const current: { userId: string | null } = { userId: null };
vi.mock("@/lib/auth-server", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    auth: vi.fn(async () => {
      if (!current.userId) throw new Error("Unauthorized");
      const user = await prisma.user.findUniqueOrThrow({ where: { id: current.userId }, include: { workspace: true } });
      return { user, workspace: user.workspace, session: null };
    }),
  };
});

const post = (body: unknown) =>
  new Request("http://localhost/api/settings/password", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "user-agent": "vitest" },
  });

describeDb("POST /api/settings/password (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { POST } = await import("./route");
  const { verifyAuditChain } = await import("@/lib/audit");
  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  let userId = "";

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Pw ${tag}`, slug: `pw-${tag}` } });
    workspaceId = ws.id;
    const u = await prisma.user.create({
      data: { workspaceId, email: `pw-${tag}@example.test`, passwordHash: await bcrypt.hash("OldPassw0rd!", 4) },
    });
    userId = u.id;
  });
  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => undefined);
  });

  it("rejects signed-out callers and a wrong current password without an audit entry", async () => {
    current.userId = null;
    expect((await POST(post({ currentPassword: "x", newPassword: "NewPassw0rd!" }) as never)).status).toBe(401);
    current.userId = userId;
    expect((await POST(post({ currentPassword: "wrong", newPassword: "NewPassw0rd!" }) as never)).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { workspaceId, action: "password_changed" } })).toBe(0);
  });

  it("changes the password and writes a hash-chained audit entry", async () => {
    current.userId = userId;
    const res = await POST(post({ currentPassword: "OldPassw0rd!", newPassword: "NewPassw0rd!" }) as never);
    expect(res.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await bcrypt.compare("NewPassw0rd!", user.passwordHash!)).toBe(true);

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId, action: "password_changed" } });
    expect(entry).toMatchObject({ userId, targetType: "user", targetId: userId, userAgent: "vitest" });
    expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.details).not.toContain("NewPassw0rd!");
    const verify = await verifyAuditChain(workspaceId);
    expect(verify.ok).toBe(true);
  });
});

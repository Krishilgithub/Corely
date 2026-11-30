import crypto from "crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb } from "./test-utils";
import { prisma } from "./db";
import {
  anonymiseAuditActor,
  canonicalAuditRow,
  logAudit,
  purgeAuditLogsBefore,
  stableStringify,
  verifyAuditChain,
} from "./audit";
import { describe } from "vitest";

describe("canonical form", () => {
  it("sorts keys at every level so jsonb reordering does not change the hash", () => {
    expect(stableStringify({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
    const row = { id: "x", workspaceId: "w", action: "a", details: "d", targetType: null, targetId: null, createdAt: new Date(0) };
    expect(canonicalAuditRow({ ...row, metadata: { b: 1, a: 2 } })).toBe(canonicalAuditRow({ ...row, metadata: { a: 2, b: 1 } }));
  });
});

describeDb("audit hash chain (DB)", () => {
  const tag = crypto.randomBytes(4).toString("hex");
  let workspaceId = "";
  let userId = "";

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `audit ${tag}`, slug: `audit-${tag}` } });
    workspaceId = ws.id;
    const user = await prisma.user.create({ data: { workspaceId, email: `audit-${tag}@example.test`, name: "Auditor" } });
    userId = user.id;
  });

  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
  });

  const req = () => new Request("http://x", { headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1", "user-agent": "vitest" } });

  it("chains rows, records IP/agent, and stays valid under concurrent writers", async () => {
    await logAudit({ workspaceId, userId, action: "test.first", details: "one", request: req(), metadata: { _actor: "forged", n: 1 } });
    await Promise.all(
      Array.from({ length: 15 }, (_, i) => logAudit({ workspaceId, userId, action: "test.concurrent", details: `c${i}` }))
    );
    const rows = await prisma.auditLog.findMany({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    expect(rows).toHaveLength(16);
    expect(rows[0].ipAddress).toBe("203.0.113.9");
    expect(rows[0].userAgent).toBe("vitest");
    expect(rows[0].prevHash).toBeNull();
    expect((rows[0].metadata as Record<string, unknown>)._actor).not.toBe("forged");
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].prevHash).toBe(rows[i - 1].hash);
      expect(rows[i].createdAt.getTime()).toBeGreaterThan(rows[i - 1].createdAt.getTime());
    }
    const result = await verifyAuditChain(workspaceId);
    expect(result).toMatchObject({ ok: true, checked: 16, problems: 0 });
  });

  it("detects an edited row", async () => {
    const row = await prisma.auditLog.findFirst({ where: { workspaceId, action: "test.concurrent" }, orderBy: { createdAt: "asc" } });
    await prisma.auditLog.update({ where: { id: row!.id }, data: { details: "tampered" } });
    const result = await verifyAuditChain(workspaceId);
    expect(result.ok).toBe(false);
    expect(result.firstProblem).toMatchObject({ id: row!.id, problem: "hash_mismatch" });
    await prisma.auditLog.update({ where: { id: row!.id }, data: { details: row!.details } });
    expect((await verifyAuditChain(workspaceId)).ok).toBe(true);
  });

  it("detects a deleted row and a re-attributed actor", async () => {
    const rows = await prisma.auditLog.findMany({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const victim = rows[5];
    await prisma.auditLog.delete({ where: { id: victim.id } });
    const afterDelete = await verifyAuditChain(workspaceId);
    expect(afterDelete.ok).toBe(false);
    expect(afterDelete.firstProblem).toMatchObject({ id: rows[6].id, problem: "broken_link" });
    // Put it back exactly as it was.
    await prisma.auditLog.create({ data: { ...victim, metadata: victim.metadata as object } });
    expect((await verifyAuditChain(workspaceId)).ok).toBe(true);

    const other = await prisma.user.create({ data: { workspaceId, email: `audit-other-${tag}@example.test` } });
    await prisma.auditLog.update({ where: { id: rows[3].id }, data: { userId: other.id } });
    const reattributed = await verifyAuditChain(workspaceId);
    expect(reattributed.firstProblem).toMatchObject({ id: rows[3].id, problem: "actor_mismatch" });
    await prisma.auditLog.update({ where: { id: rows[3].id }, data: { userId } });
    await prisma.user.delete({ where: { id: other.id } });
  });

  it("anonymising an actor (erasure) keeps the chain valid", async () => {
    const n = await anonymiseAuditActor(workspaceId, userId);
    expect(n).toBe(16);
    expect(await prisma.auditLog.count({ where: { workspaceId, OR: [{ userId: { not: null } }, { ipAddress: { not: null } }] } })).toBe(0);
    expect((await verifyAuditChain(workspaceId)).ok).toBe(true);
  });

  it("retention purge keeps the shortened chain verifiable via the anchor", async () => {
    const rows = await prisma.auditLog.findMany({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const cutoff = rows[8].createdAt;
    const deleted = await purgeAuditLogsBefore(workspaceId, cutoff);
    expect(deleted).toBe(8);
    await logAudit({ workspaceId, action: "test.after_purge", details: "after" });
    const result = await verifyAuditChain(workspaceId);
    expect(result).toMatchObject({ ok: true, checked: 16 - 8 + 2 });
    // A second purge that removes the first purge event still verifies.
    const again = await prisma.auditLog.findMany({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    await purgeAuditLogsBefore(workspaceId, again[again.length - 1].createdAt);
    expect((await verifyAuditChain(workspaceId)).ok).toBe(true);
    // Deleting the oldest remaining row is still detected.
    const oldest = await prisma.auditLog.findFirst({ where: { workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    await prisma.auditLog.delete({ where: { id: oldest!.id } });
    await logAudit({ workspaceId, action: "test.tail", details: "tail" });
    expect((await verifyAuditChain(workspaceId)).ok).toBe(false);
  });

  it("counts rows written before the chain as unchained", async () => {
    await prisma.auditLog.create({ data: { workspaceId, action: "legacy", details: "{}", createdAt: new Date(2000, 0, 1) } });
    const result = await verifyAuditChain(workspaceId);
    expect(result.unchained).toBe(1);
  });
});

/**
 * ENT-18: retention sweep, exports (no secrets), erasure, account deletion guard, workspace
 * deletion grace/cancel/purge. DB tests against corely_test.
 */
import crypto from "crypto";
import JSZip from "jszip";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
vi.mock("@/lib/email", async (orig) => ({ ...(await orig<typeof import("@/lib/email")>()), sendEmail: vi.fn(async () => ({ success: true, provider: "log", delivered: false })) }));

import { prisma } from "@/lib/db";
import { DefaultRoles } from "@/lib/rbac";
import { actAs } from "@/lib/test-access-fixtures";
import { verifyAuditChain, logAudit } from "@/lib/audit";
import { readRetention, retentionSchema, runRetentionSweep, saveRetention } from "./retention";
import { buildUserExport, buildWorkspaceExport, stripSecrets } from "./export";
import { requestDataExport, runExportJob } from "./export-jobs";
import { openExportBlob } from "./storage";
import { accountDeletionBlockers, deleteAccount, eraseMemberPersonalData } from "./erasure";
import { cancelWorkspaceDeletion, purgeDedupeKey, purgeWorkspace, requestWorkspaceDeletion } from "./workspace-deletion";
import { nextSweepAt, sweepDedupeKey } from "@/lib/jobs/register/compliance";
import * as exportsRoute from "@/app/api/exports/route";
import * as exportDownload from "@/app/api/exports/[id]/route";
import * as auditRoute from "@/app/api/audit-logs/route";
import * as auditExport from "@/app/api/audit-logs/export/route";
import * as deletionRoute from "@/app/api/workspace-deletion/route";

const DAY = 86_400_000;

describe("retention settings", () => {
  it("enforces the audit-log minimum and clamps stored values", () => {
    expect(retentionSchema.safeParse({ chatHistoryDays: null, auditLogDays: 30, disconnectedSourceDocumentsDays: null }).success).toBe(false);
    expect(retentionSchema.safeParse({ chatHistoryDays: 30, auditLogDays: 90, disconnectedSourceDocumentsDays: 7 }).success).toBe(true);
    expect(readRetention({ retention: { auditLogDays: 5, chatHistoryDays: "x" } })).toEqual({ chatHistoryDays: null, auditLogDays: 90, disconnectedSourceDocumentsDays: null });
  });

  it("strips secret-looking keys at any depth", () => {
    expect(stripSecrets({ a: 1, accessToken: "t", nested: { clientSecret: "s", ok: [{ apiKey: "k", v: 2 }] } })).toEqual({ a: 1, nested: { ok: [{ v: 2 }] } });
  });

  it("schedules the nightly sweep with a per-day dedupe key", () => {
    const at = nextSweepAt(new Date("2026-01-01T05:00:00Z"));
    expect(at.toISOString()).toBe("2026-01-02T02:15:00.000Z");
    expect(sweepDedupeKey(at)).toBe("retention.sweep:2026-01-02");
    expect(nextSweepAt(new Date("2026-01-01T01:00:00Z")).toISOString()).toBe("2026-01-01T02:15:00.000Z");
  });
});

describeDb("compliance (DB)", () => {
  const created: string[] = [];
  const tag = () => crypto.randomBytes(4).toString("hex");

  async function makeWorkspace(name = `ws ${tag()}`) {
    const t = tag();
    const ws = await prisma.workspace.create({ data: { name, slug: `b6-${t}` } });
    created.push(ws.id);
    const role = (n: string, p: string[]) => prisma.workspaceRole.create({ data: { workspaceId: ws.id, name: n, permissions: p } });
    const adminRole = await role("Admin", DefaultRoles.ADMIN.permissions);
    const viewerRole = await role("Viewer", DefaultRoles.VIEWER.permissions);
    const person = async (k: string, roleId: string) => {
      const u = await prisma.user.create({ data: { workspaceId: ws.id, email: `b6-${k}-${t}@example.test`, name: `${k} ${t}`, roleId, passwordHash: "HASHED-PASSWORD-xyz", mfaSecretEnc: "MFA-SECRET-xyz" } });
      await prisma.membership.create({ data: { userId: u.id, workspaceId: ws.id, roleId, status: "active" } });
      return u;
    };
    const admin = await person("admin", adminRole.id);
    const viewer = await person("viewer", viewerRole.id);
    return { ws, admin, viewer, adminRole, viewerRole };
  }

  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { OR: created.map((id) => ({ dedupeKey: purgeDedupeKey(id) })) } });
    for (const id of created) {
      await prisma.source.deleteMany({ where: { workspaceId: id } }).catch(() => {});
      await prisma.workspace.delete({ where: { id } }).catch(() => {});
    }
  });

  it("retention sweep deletes old chats, old audit rows (chain stays valid) and documents of long-disconnected sources", async () => {
    const { ws, admin } = await makeWorkspace();
    const old = new Date(Date.now() - 400 * DAY);
    const oldChat = await prisma.chatSession.create({ data: { workspaceId: ws.id, userId: admin.id, title: "old" } });
    await prisma.$executeRaw`UPDATE chat_sessions SET updated_at = ${old} WHERE id = ${oldChat.id}::uuid`;
    const newChat = await prisma.chatSession.create({ data: { workspaceId: ws.id, userId: admin.id, title: "new" } });

    await logAudit({ workspaceId: ws.id, userId: admin.id, action: "test.old", details: "{}" });
    await prisma.$executeRaw`UPDATE audit_logs SET created_at = ${old} WHERE workspace_id = ${ws.id}::uuid AND action = 'test.old'`;
    // Re-hash is not possible for a moved row; build the chain again from scratch for the test:
    await prisma.auditLog.deleteMany({ where: { workspaceId: ws.id } });
    await prisma.auditLog.create({ data: { workspaceId: ws.id, action: "legacy.old", details: "{}", createdAt: old } });
    await logAudit({ workspaceId: ws.id, userId: admin.id, action: "test.new", details: "{}" });

    const dead = await prisma.source.create({ data: { workspaceId: ws.id, userId: admin.id, type: "slack", name: "Dead Slack", status: "error", lastSyncedAt: old } });
    const alive = await prisma.source.create({ data: { workspaceId: ws.id, userId: admin.id, type: "notion", name: "Live", status: "synced", lastSyncedAt: old } });
    for (const s of [dead, alive]) {
      await prisma.document.create({ data: { workspaceId: ws.id, sourceId: s.id, externalId: "d1", title: "Doc" } });
    }

    await saveRetention(ws.id, { chatHistoryDays: 365, auditLogDays: 365, disconnectedSourceDocumentsDays: 30 });
    const settings = (await prisma.workspace.findUnique({ where: { id: ws.id } }))!.settings;
    expect(readRetention(settings).chatHistoryDays).toBe(365);

    const result = await runRetentionSweep(new Date(), ws.id);
    expect(result.workspaces[0]).toMatchObject({ chatsDeleted: 1, auditRowsDeleted: 1, documentsDeleted: 1, sourcesCleared: 1 });
    expect(await prisma.chatSession.findUnique({ where: { id: oldChat.id } })).toBeNull();
    expect(await prisma.chatSession.findUnique({ where: { id: newChat.id } })).not.toBeNull();
    expect(await prisma.document.count({ where: { sourceId: dead.id } })).toBe(0);
    expect(await prisma.document.count({ where: { sourceId: alive.id } })).toBe(1);
    expect(await prisma.source.findUnique({ where: { id: dead.id } })).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: "legacy.old" } })).toBe(0);
    expect((await verifyAuditChain(ws.id)).ok).toBe(true);
  });

  it("exports contain the person's data and never tokens, hashes or secrets", async () => {
    const { ws, admin, viewer } = await makeWorkspace();
    await prisma.source.create({
      data: { workspaceId: ws.id, userId: admin.id, type: "slack", name: "Slack", accessToken: "xoxb-ACCESS-TOKEN-123", refreshToken: "REFRESH-TOKEN-456", config: { webhookSecret: "WH-SECRET-789", permissions: "everyone" } },
    });
    const priv = await prisma.source.create({ data: { workspaceId: ws.id, userId: viewer.id, type: "gmail", name: "Viewer mail" } });
    await prisma.document.create({ data: { workspaceId: ws.id, sourceId: priv.id, externalId: "m1", title: "Private mail", rawContent: "PRIVATE-MAIL-BODY" } });
    await prisma.apiKey.create({ data: { workspaceId: ws.id, name: "k", keyHash: `HASH-${tag()}`, hint: "ck_live_ab", keyPrefix: "ck_live_ab", scopes: ["ask"] } });
    const chat = await prisma.chatSession.create({ data: { workspaceId: ws.id, userId: admin.id, title: "My chat" } });
    await prisma.chatMessage.create({ data: { sessionId: chat.id, sender: "user", text: "hello export" } });
    await prisma.chatSession.create({ data: { workspaceId: ws.id, userId: viewer.id, title: "Viewer private chat" } });
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "m", content: "memo", sourceName: admin.name! } });
    // Saved from Ask/a workflow: the author is only in authorId (sourceName is "Workflow").
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "wf", content: "AUTHORED-BY-ID", sourceName: "Workflow", authorId: admin.id } });
    // Someone else's memory that happens to carry the admin's name is not the admin's.
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "x", content: "NOT-ADMINS", sourceName: admin.name!, authorId: viewer.id } });
    await prisma.notification.create({ data: { workspaceId: ws.id, userId: admin.id, title: "hi", message: "there" } });

    const files = async (buf: Buffer) => {
      const zip = await JSZip.loadAsync(buf);
      const out: Record<string, string> = {};
      for (const name of Object.keys(zip.files)) out[name] = await zip.files[name].async("string");
      return out;
    };
    const forbidden = ["xoxb-ACCESS-TOKEN-123", "REFRESH-TOKEN-456", "WH-SECRET-789", "HASHED-PASSWORD-xyz", "MFA-SECRET-xyz", "HASH-"];

    const user = await files(await buildUserExport(ws.id, admin.id));
    expect(Object.keys(user)).toEqual(expect.arrayContaining(["profile.json", "chats.json", "memories.json", "notifications.json"]));
    expect(user["chats.json"]).toContain("hello export");
    expect(user["chats.json"]).not.toContain("Viewer private chat");
    expect(JSON.parse(user["memories.json"])).toHaveLength(2);
    expect(user["memories.json"]).toContain("AUTHORED-BY-ID");
    expect(user["memories.json"]).not.toContain("NOT-ADMINS");
    for (const s of forbidden) expect(Object.values(user).join("\n")).not.toContain(s);

    const all = await files(await buildWorkspaceExport(ws.id, admin.id));
    const text = Object.values(all).join("\n");
    for (const s of forbidden) expect(text).not.toContain(s);
    expect(text).not.toContain("PRIVATE-MAIL-BODY");
    expect(text).not.toContain("Viewer private chat");
    const manifest = JSON.parse(all["manifest.json"]);
    expect(manifest.omitted.privateSources[0]).toMatchObject({ name: "Viewer mail", documents: 1 });
    expect(manifest.omitted.privateChats.count).toBe(1);
    expect(all["audit-log.jsonl"]).toBeDefined();
  });

  it("export job stores the ZIP in the DB, notifies, and only the requester (or an admin for workspace exports) can download", async () => {
    const { ws, admin, viewer } = await makeWorkspace();
    const exp = await requestDataExport({ workspaceId: ws.id, userId: viewer.id, scope: "user" });
    await expect(requestDataExport({ workspaceId: ws.id, userId: viewer.id, scope: "user" })).rejects.toThrow(/already/);
    const job = await prisma.job.findFirst({ where: { dedupeKey: `export.build:${exp.id}` } });
    expect(job).not.toBeNull();
    await runExportJob({ exportId: exp.id });
    const row = await prisma.dataExport.findUnique({ where: { id: exp.id } });
    expect(row?.status).toBe("ready");
    expect(row?.storagePath?.startsWith("db:")).toBe(true);
    expect(row!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
    const blob = await openExportBlob(row!.storagePath!);
    expect(blob.kind).toBe("bytes");
    expect(await prisma.notification.count({ where: { userId: viewer.id, title: "Your data export is ready" } })).toBe(1);

    const get = (id: string) => exportDownload.GET(new Request("http://x") as never, { params: Promise.resolve({ id }) });
    actAs(admin);
    expect((await get(exp.id)).status).toBe(404);
    actAs(viewer);
    const dl = await get(exp.id);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("application/zip");

    // Viewers cannot request a workspace export; list never leaks storage paths.
    const denied = await exportsRoute.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ scope: "workspace" }) }) as never);
    expect(denied.status).toBe(403);
    const list = await (await exportsRoute.GET()).json();
    expect(JSON.stringify(list)).not.toContain("db:");

    // Expired exports are refused.
    await prisma.dataExport.update({ where: { id: exp.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await get(exp.id)).status).toBe(410);
    await runRetentionSweep(new Date(), ws.id);
    expect((await prisma.dataExport.findUnique({ where: { id: exp.id } }))?.status).toBe("expired");
  });

  it("erases a member's personal data and anonymises their audit rows without breaking the chain", async () => {
    const { ws, admin, viewer } = await makeWorkspace();
    await prisma.chatSession.create({ data: { workspaceId: ws.id, userId: viewer.id, title: "c" } });
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "m", content: "x", sourceName: viewer.email } });
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "keep", content: "x", sourceName: admin.email } });
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "by id", content: "x", sourceName: "Ask Noviant", authorId: viewer.id } });
    await prisma.orgMemory.create({ data: { workspaceId: ws.id, category: "decision", title: "keep too", content: "x", sourceName: viewer.email, authorId: admin.id } });
    await prisma.externalIdentity.create({ data: { userId: viewer.id, provider: "slack", externalId: `U-${tag()}`, email: viewer.email } });
    await prisma.session.create({ data: { userId: viewer.id, workspaceId: ws.id, expiresAt: new Date(Date.now() + DAY) } });
    await logAudit({ workspaceId: ws.id, userId: viewer.id, action: "test.viewer", details: "{}", request: new Request("http://x", { headers: { "x-forwarded-for": "198.51.100.7" } }) });

    const summary = await eraseMemberPersonalData({ workspaceId: ws.id, targetUserId: viewer.id, actorUserId: admin.id });
    expect(summary).toMatchObject({ chats: 1, memories: 2, identities: 1, sessions: 1, auditRowsAnonymised: 1 });
    expect((await prisma.orgMemory.findMany({ where: { workspaceId: ws.id }, orderBy: { title: "asc" } })).map((m) => m.title)).toEqual(["keep", "keep too"]);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, OR: [{ userId: viewer.id }, { ipAddress: "198.51.100.7" }] } })).toBe(0);
    expect((await verifyAuditChain(ws.id)).ok).toBe(true);
    expect(await prisma.user.findUnique({ where: { id: viewer.id } })).not.toBeNull();
  });

  it("account deletion: sole admin and sole member are blocked; otherwise personal sources go and workspace tools are handed over", async () => {
    const { ws, admin, viewer } = await makeWorkspace();
    expect((await accountDeletionBlockers(admin.id)).map((b) => b.reason)).toEqual(["sole_admin"]);
    expect(await accountDeletionBlockers(viewer.id)).toEqual([]);

    const solo = await makeWorkspace();
    await prisma.membership.delete({ where: { userId_workspaceId: { userId: solo.viewer.id, workspaceId: solo.ws.id } } });
    await prisma.user.update({ where: { id: solo.viewer.id }, data: { workspaceId: ws.id } });
    await prisma.membership.create({ data: { userId: solo.viewer.id, workspaceId: ws.id, roleId: null } });
    expect((await accountDeletionBlockers(solo.admin.id)).map((b) => b.reason)).toEqual(["sole_member"]);
    await expect(deleteAccount({ userId: solo.admin.id })).rejects.toThrow(/only member/);

    const mail = await prisma.source.create({ data: { workspaceId: ws.id, userId: viewer.id, type: "gmail", name: "mail" } });
    const slack = await prisma.source.create({ data: { workspaceId: ws.id, userId: viewer.id, type: "slack", name: "slack" } });
    await logAudit({ workspaceId: ws.id, userId: viewer.id, action: "test.before_delete", details: "{}" });
    await deleteAccount({ userId: viewer.id });
    expect(await prisma.user.findUnique({ where: { id: viewer.id } })).toBeNull();
    expect(await prisma.source.findUnique({ where: { id: mail.id } })).toBeNull();
    expect((await prisma.source.findUnique({ where: { id: slack.id } }))?.userId).toBe(admin.id);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: "account.delete", targetId: viewer.id } })).toBe(1);
    expect((await verifyAuditChain(ws.id)).ok).toBe(true);
  });

  it("workspace deletion: confirm by name, grace period, cancel, then purge", async () => {
    const { ws, admin, viewer } = await makeWorkspace(`Acme ${tag()}`);
    actAs(viewer);
    const denied = await deletionRoute.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ confirmName: ws.name }) }) as never);
    expect(denied.status).toBe(403);
    actAs(admin);
    const wrong = await deletionRoute.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ confirmName: "acme" }) }) as never);
    expect(wrong.status).toBe(400);

    const req = await requestWorkspaceDeletion({ workspaceId: ws.id, userId: admin.id, confirmName: ws.name });
    expect(req.deletionScheduledFor.getTime() - req.deletionRequestedAt.getTime()).toBe(30 * DAY);
    const job = await prisma.job.findFirst({ where: { dedupeKey: purgeDedupeKey(ws.id) } });
    expect(job?.workspaceId).toBeNull();
    expect(job!.runAt.getTime()).toBe(req.deletionScheduledFor.getTime());
    expect(await purgeWorkspace(ws.id)).toMatchObject({ purged: false, reason: "not_due" });

    await cancelWorkspaceDeletion({ workspaceId: ws.id, userId: admin.id });
    expect(await prisma.job.count({ where: { dedupeKey: purgeDedupeKey(ws.id) } })).toBe(0);
    expect(await purgeWorkspace(ws.id, new Date(Date.now() + 40 * DAY))).toMatchObject({ purged: false, reason: "cancelled" });
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: { in: ["workspace.delete_request", "workspace.delete_cancel"] } } })).toBe(2);

    // A member who also belongs to another workspace keeps their account.
    const other = await makeWorkspace();
    await prisma.membership.create({ data: { userId: viewer.id, workspaceId: other.ws.id, roleId: other.viewerRole.id } });
    const src = await prisma.source.create({ data: { workspaceId: ws.id, userId: admin.id, type: "slack", name: "s" } });
    const doc = await prisma.document.create({ data: { workspaceId: ws.id, sourceId: src.id, externalId: "x", title: "t" } });
    await prisma.$executeRaw`INSERT INTO document_chunks (workspace_id, document_id, source_id, content, chunk_index) VALUES (${ws.id}::uuid, ${doc.id}::uuid, ${src.id}::uuid, 'chunk', 0)`;

    await requestWorkspaceDeletion({ workspaceId: ws.id, userId: admin.id, confirmName: ws.name });
    const result = await purgeWorkspace(ws.id, new Date(Date.now() + 31 * DAY));
    expect(result).toMatchObject({ purged: true, chunks: 1, documents: 1, usersKept: 1 });
    expect(await prisma.workspace.findUnique({ where: { id: ws.id } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: admin.id } })).toBeNull();
    expect((await prisma.user.findUnique({ where: { id: viewer.id } }))?.workspaceId).toBe(other.ws.id);
    expect(await prisma.job.count({ where: { dedupeKey: purgeDedupeKey(ws.id), status: "queued" } })).toBe(1); // the job row survives (no FK)
  });

  it("audit log routes: audit:read required; filters and CSV export of the filtered range", async () => {
    const { ws, admin, viewer } = await makeWorkspace();
    await logAudit({ workspaceId: ws.id, userId: admin.id, action: "source.delete", details: "=HYPERLINK(1)" });
    await logAudit({ workspaceId: ws.id, userId: viewer.id, action: "chat.export", details: "{}" });
    actAs(viewer);
    expect((await auditRoute.GET(new Request("http://x/api/audit-logs") as never)).status).toBe(403);
    actAs(admin);
    const res = await auditRoute.GET(new Request(`http://x/api/audit-logs?userId=${viewer.id}`) as never);
    const body = await res.json();
    expect(body.data.logs.map((l: { action: string }) => l.action)).toEqual(["chat.export"]);
    expect(body.data.actors.length).toBe(2);
    const future = await auditRoute.GET(new Request("http://x/api/audit-logs?from=2999-01-01") as never);
    expect((await future.json()).data.logs).toHaveLength(0);

    const csv = await auditExport.GET(new Request("http://x/api/audit-logs/export?action=source.delete") as never);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    const text = await csv.text();
    const lines = text.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("source.delete");
    expect(lines[1]).toContain(`"'=HYPERLINK(1)"`); // formula-looking cells are neutralised for spreadsheets
    expect(await prisma.auditLog.count({ where: { workspaceId: ws.id, action: "audit.export" } })).toBe(1);
  });
});

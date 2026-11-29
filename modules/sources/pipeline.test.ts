import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { EMBEDDING_MODEL } from "@/lib/embeddings";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import {
  startSyncRun,
  upsertDocument,
  purgeUnseen,
  deleteDocuments,
  deleteDocumentById,
  finishSyncRun,
} from "./pipeline";

const fakeVectors = async (texts: string[]) => texts.map((_, i) => Array.from({ length: 1536 }, (__, j) => (j === i % 1536 ? 1 : 0.001)));
const longText = (word: string) => Array.from({ length: 120 }, (_, i) => `${word}${i}`).join(" ");

describeDb("ingestion pipeline (Postgres, embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("notion");
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });

  async function chunkRows(documentId: string) {
    return prisma.$queryRaw<Array<{ chunk_index: number; dims: number; embedding_model: string; content: string }>>`
      SELECT chunk_index, vector_dims(embedding) AS dims, embedding_model, content
        FROM document_chunks WHERE document_id = ${documentId}::uuid ORDER BY chunk_index`;
  }

  it("adds, skips unchanged, updates, and records run stats + source status", async () => {
    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "manual" });
    expect((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).status).toBe("syncing");

    const updatedAt = new Date("2026-03-01T10:00:00Z");
    const added = await upsertDocument({
      runId: run.id, sourceId: fx.source.id, externalId: "page-1", title: "Roadmap",
      url: "https://notion.so/page-1", content: longText("alpha"), sourceUpdatedAt: updatedAt,
      metadata: { provider: "notion", scopes: [] },
    });
    expect(added.status).toBe("added");
    expect(embed).toHaveBeenCalledWith(expect.any(Array), { workspaceId: fx.workspace.id });

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: added.documentId } });
    expect(doc.indexStatus).toBe("indexed");
    expect(doc.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.lastSeenAt?.getTime()).toBe(run.startedAt.getTime());
    expect(doc.sourceUpdatedAt?.toISOString()).toBe(updatedAt.toISOString());
    const rows = await chunkRows(added.documentId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => r.dims === 1536 && r.embedding_model === EMBEDDING_MODEL)).toBe(true);
    expect(rows[0].content.startsWith("[Roadmap]")).toBe(true);

    embed.mockClear();
    const same = await upsertDocument({
      runId: run.id, sourceId: fx.source.id, externalId: "page-1", title: "Roadmap",
      url: "https://notion.so/page-1-moved", content: longText("alpha"),
    });
    expect(same.status).toBe("unchanged");
    expect(embed).not.toHaveBeenCalled();
    expect((await prisma.document.findUniqueOrThrow({ where: { id: added.documentId } })).url).toBe("https://notion.so/page-1-moved");

    const changed = await upsertDocument({
      runId: run.id, sourceId: fx.source.id, externalId: "page-1", title: "Roadmap", content: "short new body for the roadmap page that is long enough",
    });
    expect(changed.status).toBe("updated");
    expect(changed.documentId).toBe(added.documentId);
    const after = await chunkRows(added.documentId);
    expect(after).toHaveLength(1); // old chunks replaced, not appended
    expect(after[0].content).toContain("short new body");

    await finishSyncRun(run.id, { status: "succeeded" });
    const runRow = await prisma.syncRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(runRow).toMatchObject({ status: "succeeded", itemsSeen: 3, itemsAdded: 1, itemsUpdated: 1, itemsFailed: 0 });
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.status).toBe("synced");
    expect(source.errorMessage).toBeNull();
    expect(source.itemsIndexed).toBe(1);
    expect(source.lastSyncedAt).not.toBeNull();
    expect(source.nextSyncAt!.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
  });

  it("keeps the hash on embedding failure so the next sync retries (CON-07)", async () => {
    const ok = await upsertDocument({ sourceId: fx.source.id, externalId: "page-2", title: "Spec", content: longText("beta") });
    const before = await prisma.document.findUniqueOrThrow({ where: { id: ok.documentId } });

    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "schedule" });
    embed.mockRejectedValueOnce(new Error("OpenAI embeddings rate limit or quota exceeded (429)."));
    const failed = await upsertDocument({ runId: run.id, sourceId: fx.source.id, externalId: "page-2", title: "Spec", content: longText("gamma") });
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/429/);

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: ok.documentId } });
    expect(doc.indexStatus).toBe("failed");
    expect(doc.indexError).toMatch(/429/);
    expect(doc.contentHash).toBe(before.contentHash); // not advanced
    expect((await chunkRows(ok.documentId)).length).toBeGreaterThan(0); // old chunks still searchable

    await finishSyncRun(run.id, { status: "partial" });
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.status).toBe("synced");
    expect(source.errorMessage).toMatch(/1 item could not be indexed/);

    // Same content again: not "unchanged", because the last attempt failed.
    const retried = await upsertDocument({ sourceId: fx.source.id, externalId: "page-2", title: "Spec", content: longText("gamma") });
    expect(retried.status).toBe("updated");
    const fixed = await prisma.document.findUniqueOrThrow({ where: { id: ok.documentId } });
    expect(fixed.indexStatus).toBe("indexed");
    expect(fixed.indexError).toBeNull();
    expect(fixed.contentHash).not.toBe(before.contentHash);
  });

  it("stores a brand-new document as failed (no hash) when embedding fails", async () => {
    embed.mockRejectedValueOnce(new Error("OPENAI_API_KEY is not set."));
    const res = await upsertDocument({ sourceId: fx.source.id, externalId: "page-new-fail", title: "New", content: longText("delta") });
    expect(res.status).toBe("failed");
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.documentId } });
    expect(doc).toMatchObject({ indexStatus: "failed", contentHash: null });
    expect(await chunkRows(res.documentId)).toHaveLength(0);
  });

  it("keeps chunker metadata (headings) merged over document metadata, with time and model per chunk", async () => {
    const t = new Date("2026-04-02T08:30:00Z");
    const body = `# Launch plan\n\n${longText("plan")}\n\n## Risks\n\n${longText("risk")}`;
    const res = await upsertDocument({
      sourceId: fx.source.id, externalId: "page-headings", title: "Plan", content: body, sourceUpdatedAt: t,
      metadata: { provider: "notion", scopes: [] },
    });
    const rows = await prisma.$queryRaw<Array<{ metadata: Record<string, unknown>; token_count: number; source_updated_at: Date; embedding_model: string }>>`
      SELECT metadata, token_count, source_updated_at, embedding_model FROM document_chunks
       WHERE document_id = ${res.documentId}::uuid ORDER BY chunk_index`;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.metadata).toMatchObject({ provider: "notion", headings: expect.arrayContaining(["Launch plan"]) });
      expect(r.token_count).toBeGreaterThan(0);
      expect(r.source_updated_at.toISOString()).toBe(t.toISOString());
      expect(r.embedding_model).toBe(EMBEDDING_MODEL);
    }
  });

  it("stores pre-chunked content with per-chunk times", async () => {
    const t1 = new Date("2026-02-01T09:00:00Z");
    const res = await upsertDocument({
      sourceId: fx.source.id, externalId: "channel-1", title: "#general", content: "",
      chunks: [
        { content: "first message", sourceUpdatedAt: t1, metadata: { ts: "1" } },
        { content: "   " },
        { content: "second message" },
      ],
    });
    expect(res.status).toBe("added");
    const rows = await prisma.$queryRaw<Array<{ content: string; source_updated_at: Date | null; metadata: Record<string, unknown> }>>`
      SELECT content, source_updated_at, metadata FROM document_chunks WHERE document_id = ${res.documentId}::uuid ORDER BY chunk_index`;
    expect(rows.map(r => r.content)).toEqual(["first message", "second message"]);
    expect(rows[0].source_updated_at?.toISOString()).toBe(t1.toISOString());
    expect(rows[0].metadata).toMatchObject({ ts: "1" });
  });

  it("purges documents not seen in a full run, and deletes by external id / id", async () => {
    const fx2 = await createWorkspaceFixture("google_drive");
    try {
      const s = fx2.source.id;
      await upsertDocument({ sourceId: s, externalId: "keep", title: "Keep", content: longText("k") });
      await upsertDocument({ sourceId: s, externalId: "gone", title: "Gone", content: longText("g") });
      await upsertDocument({ sourceId: s, externalId: "drop", title: "Drop", content: longText("d") });
      await upsertDocument({ sourceId: s, externalId: "rm", title: "Rm", content: longText("r") });

      const run = await startSyncRun({ sourceId: s, trigger: "schedule" });
      for (const id of ["keep", "drop", "rm"]) {
        await upsertDocument({ runId: run.id, sourceId: s, externalId: id, title: id === "keep" ? "Keep" : id === "drop" ? "Drop" : "Rm", content: longText(id === "keep" ? "k" : id === "drop" ? "d" : "r") });
      }
      expect(await purgeUnseen({ runId: run.id, sourceId: s })).toBe(1);
      expect(await prisma.document.findFirst({ where: { sourceId: s, externalId: "gone" } })).toBeNull();

      expect(await deleteDocuments({ runId: run.id, sourceId: s, externalIds: ["drop", "not-there"] })).toBe(1);
      await finishSyncRun(run.id, { status: "succeeded" });
      const runRow = await prisma.syncRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(runRow.itemsDeleted).toBe(2);

      const rm = await prisma.document.findFirstOrThrow({ where: { sourceId: s, externalId: "rm" } });
      await deleteDocumentById(rm.id);
      expect(await prisma.document.count({ where: { sourceId: s } })).toBe(1);
      expect(await prisma.documentChunk.count({ where: { documentId: rm.id } })).toBe(0);
      expect((await prisma.source.findUniqueOrThrow({ where: { id: s } })).itemsIndexed).toBe(1);

      // purge refuses runs of another source or finished runs
      await expect(purgeUnseen({ runId: run.id, sourceId: fx.source.id })).rejects.toThrow();
      await expect(purgeUnseen({ runId: run.id, sourceId: s })).rejects.toThrow(/succeeded/);
    } finally {
      await deleteWorkspaceFixture(fx2.workspace.id);
    }
  });

  it("a failed run sets the source to error with the message and keeps lastSyncedAt", async () => {
    const fx3 = await createWorkspaceFixture("slack");
    try {
      const run = await startSyncRun({ sourceId: fx3.source.id, trigger: "manual" });
      await finishSyncRun(run.id, { status: "failed", error: "401 Re-Auth Required: reconnect Slack." });
      const source = await prisma.source.findUniqueOrThrow({ where: { id: fx3.source.id } });
      expect(source.status).toBe("error");
      expect(source.errorMessage).toBe("401 Re-Auth Required: reconnect Slack.");
      expect(source.lastSyncedAt).toBeNull();
      expect(source.nextSyncAt).not.toBeNull();
      const runRow = await prisma.syncRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(runRow.status).toBe("failed");
      expect(runRow.finishedAt).not.toBeNull();
    } finally {
      await deleteWorkspaceFixture(fx3.workspace.id);
    }
  });
});

// ── Wave 2 groundwork: mirrored access (CON-02) ───────────────────────────────
import { describeDb as describeAccessDb } from "@/lib/test-utils";
import { applyDocumentAccess } from "./pipeline";
import { prisma as accessPrisma } from "@/lib/db";
import { it as accessIt, expect as accessExpect } from "vitest";

describeAccessDb("applyDocumentAccess", () => {
  accessIt("replaces the access list and stores the mode, lower-casing emails and domains", async () => {
    const ws = await accessPrisma.workspace.create({ data: { name: "acl-ws", slug: `acl-${Date.now()}-${Math.random().toString(36).slice(2)}` } });
    const user = await accessPrisma.user.create({ data: { workspaceId: ws.id, email: `acl-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test` } });
    const src = await accessPrisma.source.create({ data: { workspaceId: ws.id, userId: user.id, type: "google_drive", name: "Drive" } });
    const doc = await accessPrisma.document.create({ data: { workspaceId: ws.id, sourceId: src.id, externalId: "f1", title: "Plan" } });
    try {
      await applyDocumentAccess(accessPrisma, doc.id, {
        mode: "restricted",
        principals: [
          { type: "email", id: "Priya@Acme.com" },
          { type: "email", id: "priya@acme.com" },
          { type: "domain", id: "ACME.com" },
          { type: "external_group", id: "C123", provider: "slack" },
        ],
      });
      const rows = await accessPrisma.documentAccess.findMany({ where: { documentId: doc.id }, orderBy: { principalType: "asc" } });
      accessExpect(rows.map(r => `${r.principalType}:${r.principalId}`)).toEqual(["domain:acme.com", "email:priya@acme.com", "external_group:C123"]);
      accessExpect((await accessPrisma.document.findUnique({ where: { id: doc.id } }))?.aclMode).toBe("restricted");

      await applyDocumentAccess(accessPrisma, doc.id, { mode: "public" });
      accessExpect(await accessPrisma.documentAccess.count({ where: { documentId: doc.id } })).toBe(0);
      accessExpect((await accessPrisma.document.findUnique({ where: { id: doc.id } }))?.aclMode).toBe("public");

      await applyDocumentAccess(accessPrisma, doc.id, undefined); // no-op
      accessExpect((await accessPrisma.document.findUnique({ where: { id: doc.id } }))?.aclMode).toBe("public");
    } finally {
      await accessPrisma.workspace.delete({ where: { id: ws.id } });
    }
  });
});

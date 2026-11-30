/** Learning loop in retrieval: feedback re-weights eligible candidates, never widens what is returned. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/embeddings", () => ({
  generateEmbedding: vi.fn(async () => {
    throw new Error("no embeddings in tests");
  }),
  EMBEDDING_MODEL: "text-embedding-3-small",
}));
vi.mock("./rerank", () => ({ rerankPassages: vi.fn() }));

const { applyFeedbackBoost } = await import("./hybrid");

describe("applyFeedbackBoost", () => {
  const cands = [
    { id: "a", documentId: "A", score: 1 },
    { id: "b", documentId: "B", score: 0.95 },
    { id: "c", documentId: "C", score: 0.5 },
  ];

  it("multiplies scores by the document's boost and re-sorts", async () => {
    const r = await applyFeedbackBoost(cands, async () => new Map([["B", 1.15], ["A", 0.9]]));
    expect(r.candidates.map((c) => c.id)).toEqual(["b", "a", "c"]);
    expect(r.candidates[0].score).toBeCloseTo(0.95 * 1.15);
    expect(r.boosted).toBe(2);
  });

  it("clamps out-of-range multipliers so feedback can only nudge", async () => {
    const r = await applyFeedbackBoost(cands, async () => new Map([["C", 50], ["A", 0]]));
    expect(r.candidates.find((c) => c.id === "c")!.score).toBeCloseTo(0.5 * 1.2);
    expect(r.candidates.find((c) => c.id === "a")!.score).toBeCloseTo(0.8);
    expect(r.candidates.map((c) => c.id)).toEqual(["b", "a", "c"]);
  });

  it("returns exactly the same candidates (no additions) and survives a failed lookup", async () => {
    const r = await applyFeedbackBoost(cands, async () => new Map([["X", 1.15]]));
    expect(r.candidates).toEqual(cands);
    const failed = await applyFeedbackBoost(cands, async () => {
      throw new Error("db down");
    });
    expect(failed).toEqual({ candidates: cands, boosted: 0 });
  });
});

describeDb("hybridSearch with feedback (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { hybridSearch } = await import("./hybrid");
  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  const src: Record<string, string> = {};
  const docs: Record<string, string> = {};

  async function addDoc(key: string, sourceKey: string, content: string, extra: { aclMode?: string; feedbackScore?: number } = {}) {
    const d = await prisma.document.create({
      data: { workspaceId, sourceId: src[sourceKey], externalId: `${key}-${tag}`, title: key, ...extra },
    });
    docs[key] = d.id;
    // No embedding: ranking comes from full-text search only, so the test controls the order.
    await prisma.$executeRaw`
      INSERT INTO document_chunks (id, workspace_id, document_id, source_id, content, chunk_index, metadata)
      VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${d.id}::uuid, ${src[sourceKey]}::uuid, ${content}, 0, '{}'::jsonb)`;
  }
  const setFeedback = (key: string, feedbackScore: number) => prisma.document.update({ where: { id: docs[key] }, data: { feedbackScore } });

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Feedback ${tag}`, slug: `feedback-${tag}` } });
    workspaceId = ws.id;
    const u = await prisma.user.create({ data: { workspaceId, email: `feedback-${tag}@example.test`, role: "admin" } });
    for (const key of ["Visible", "Hidden"]) {
      src[key] = (await prisma.source.create({ data: { workspaceId, userId: u.id, type: "notion", name: `${key} ${tag}` } })).id;
    }
    await addDoc("strong", "Visible", "Zephyr rollout checklist. The zephyr rollout checklist covers zephyr rollout steps.");
    await addDoc("weaker", "Visible", "Zephyr rollout checklist, short version, plus unrelated meeting notes about lunch and parking.");
    // Highly rated but must never appear: partial match (fails the relevance check), hidden source, ACL-restricted.
    await addDoc("partial", "Visible", "Zephyr notes only.", { feedbackScore: 1 });
    await addDoc("hidden", "Hidden", "Zephyr rollout checklist from a source the reader cannot see.", { feedbackScore: 1 });
    await addDoc("restricted", "Visible", "Zephyr rollout checklist restricted in the tool.", { aclMode: "restricted", feedbackScore: 1 });
  });
  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { email: `feedback-${tag}@example.test` } });
  });

  const access = { ownedSourceIds: [] as string[], principals: { userId: "", emails: [], domains: [], externalUsers: [] } };
  const search = () =>
    hybridSearch({ workspaceId, query: "zephyr rollout checklist", sourceIds: [src.Visible], access, embedding: (() => { const v = new Array(1536).fill(0); v[100] = 1; return v; })() });

  it("without feedback the stronger full-text match ranks first", async () => {
    const r = await search();
    expect(r.chunks.map((c) => c.documentId)).toEqual([docs.strong, docs.weaker]);
    expect(r.diagnostics.feedbackBoosted).toBe(0);
  });

  it("a well-rated document moves up and a badly rated one down", async () => {
    await setFeedback("weaker", 1);
    const up = await search();
    expect(up.chunks.map((c) => c.documentId)).toEqual([docs.weaker, docs.strong]);
    expect(up.diagnostics.feedbackBoosted).toBe(1);

    await setFeedback("weaker", 0);
    await setFeedback("strong", -1);
    const down = await search();
    expect(down.chunks.map((c) => c.documentId)).toEqual([docs.weaker, docs.strong]);
    await setFeedback("strong", 0);
  });

  it("never returns highly rated documents that fail scope, ACL or relevance checks", async () => {
    await setFeedback("weaker", 1);
    const r = await search();
    const ids = r.chunks.map((c) => c.documentId);
    expect(ids).not.toContain(docs.partial);
    expect(ids).not.toContain(docs.hidden);
    expect(ids).not.toContain(docs.restricted);
    expect(ids).toHaveLength(2);
    await setFeedback("weaker", 0);
  });
});

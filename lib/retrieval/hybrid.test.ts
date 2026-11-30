import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

const generateEmbedding = vi.fn(async (...args: [string]): Promise<number[]> => {
  void args;
  throw new Error("no embeddings in tests");
});
vi.mock("@/lib/embeddings", () => ({ generateEmbedding, EMBEDDING_MODEL: "text-embedding-3-small" }));
const rerankPassages = vi.fn();
vi.mock("./rerank", () => ({ rerankPassages }));

const DIM = 1536;
/** A unit vector mixing basis directions, e.g. vec([0, 1], [0.8, 0.6]). */
function vec(dims: number[], weights?: number[]): number[] {
  const v = new Array(DIM).fill(0);
  dims.forEach((d, i) => (v[d] = weights?.[i] ?? 1));
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}

describeDb("hybridSearch (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { hybridSearch } = await import("./hybrid");
  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  let otherWorkspaceId = "";
  const src: Record<string, string> = {};
  const docs: Record<string, string> = {};
  const chunks: Record<string, string> = {};

  async function addDoc(key: string, sourceKey: string, title: string, ws = workspaceId) {
    const d = await prisma.document.create({
      data: { workspaceId: ws, sourceId: src[sourceKey], externalId: `${key}-${tag}`, title, url: `https://docs.example.com/${key}` },
    });
    docs[key] = d.id;
  }
  async function addChunk(key: string, docKey: string, sourceKey: string, content: string, embedding: number[] | null, ws = workspaceId, index = 0) {
    const id = randomUUID();
    const v = embedding ? `[${embedding.join(",")}]` : null;
    await prisma.$executeRaw`
      INSERT INTO document_chunks (id, workspace_id, document_id, source_id, content, chunk_index, metadata, embedding)
      VALUES (${id}::uuid, ${ws}::uuid, ${docs[docKey]}::uuid, ${src[sourceKey]}::uuid, ${content}, ${index}, '{}'::jsonb, ${v}::vector)`;
    chunks[key] = id;
  }

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Hybrid ${tag}`, slug: `hybrid-${tag}` } });
    workspaceId = ws.id;
    const other = await prisma.workspace.create({ data: { name: `Other ${tag}`, slug: `hybrid-other-${tag}` } });
    otherWorkspaceId = other.id;
    const u = await prisma.user.create({ data: { workspaceId, email: `hybrid-${tag}@example.test`, role: "admin" } });
    const ou = await prisma.user.create({ data: { workspaceId: otherWorkspaceId, email: `hybrid-o-${tag}@example.test`, role: "admin" } });
    for (const key of ["A", "B", "Hidden"]) {
      const s = await prisma.source.create({ data: { workspaceId, userId: u.id, type: "notion", name: `${key} ${tag}` } });
      src[key] = s.id;
    }
    const os = await prisma.source.create({ data: { workspaceId: otherWorkspaceId, userId: ou.id, type: "notion", name: `O ${tag}` } });
    src.Other = os.id;

    await addDoc("atlas", "A", "Atlas launch plan");
    await addDoc("pricing", "B", "Pricing");
    await addDoc("tickets", "B", "Ticket log");
    await addDoc("secret", "Hidden", "Private HR notes");
    await addDoc("otherws", "Other", "Other workspace doc", otherWorkspaceId);

    // Five strongly matching chunks in ONE document (diversity test).
    for (let i = 0; i < 5; i++) {
      await addChunk(`atlas${i}`, "atlas", "A", `Atlas launch timeline part ${i}: the launch moved to May after review ${i}.`, vec([0, 10 + i], [1, 0.15]), workspaceId, i);
    }
    await addChunk("pricing", "pricing", "B", "Finance approved the pricing tiers. The launch of Atlas needs pricing first.", vec([0, 2], [0.7, 0.7]));
    await addChunk("ticket", "tickets", "B", "Status update: PLAT-412 is blocked on the vendor contract.", vec([5]));
    await addChunk("keyword", "tickets", "B", "Quarterly vendor escalation summary for the procurement board.", vec([6]), workspaceId, 1);
    await addChunk("noembed", "tickets", "B", "Unembedded note about vendor escalation procurement board.", null, workspaceId, 2);
    // Same text and vector in a source the caller cannot see, and in another workspace.
    await addChunk("secret", "secret", "Hidden", "Atlas launch timeline: the launch moved to May. PLAT-412 salary data.", vec([0]));
    await addChunk("otherws", "otherws", "Other", "Atlas launch timeline: the launch moved to May. PLAT-412.", vec([0]), otherWorkspaceId);
  });

  beforeEach(() => {
    generateEmbedding.mockClear();
    rerankPassages.mockReset();
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.user.deleteMany({ where: { email: { in: [`hybrid-${tag}@example.test`, `hybrid-o-${tag}@example.test`] } } });
  });

  const visible = () => [src.A, src.B];
  // A reader who owns none of these sources and holds no principals (documents here are all aclMode "source").
  const access = { ownedSourceIds: [] as string[], principals: { userId: "", emails: [], domains: [], externalUsers: [] } };

  it("never returns chunks from sources outside the scope or from another workspace", async () => {
    const r = await hybridSearch({ workspaceId, query: "Atlas launch timeline PLAT-412", sourceIds: visible(), access, embedding: vec([0]) });
    const ids = r.chunks.map((c) => c.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(chunks.secret);
    expect(ids).not.toContain(chunks.otherws);
    expect(new Set(r.chunks.map((c) => c.sourceId))).toEqual(new Set([src.A, src.B]));

    // Even a source id from another workspace passed by mistake does not leak.
    const cross = await hybridSearch({ workspaceId, query: "Atlas launch", sourceIds: [src.Other], access, embedding: vec([0]) });
    expect(cross.chunks).toEqual([]);
  });

  it("returns nothing (and runs no query) with an empty scope", async () => {
    const r = await hybridSearch({ workspaceId, query: "Atlas", sourceIds: [], access, embedding: vec([0]) });
    expect(r.chunks).toEqual([]);
    expect(generateEmbedding).not.toHaveBeenCalled();
  });

  it("caps chunks per document so one document cannot take every slot", async () => {
    const r = await hybridSearch({ workspaceId, query: "Atlas launch timeline", sourceIds: visible(), access, embedding: vec([0]), limit: 8, maxPerDocument: 3 });
    const fromAtlas = r.chunks.filter((c) => c.documentId === docs.atlas).length;
    expect(fromAtlas).toBe(3);
    expect(r.chunks.some((c) => c.id === chunks.pricing)).toBe(true);
    expect(r.chunks[0].documentId).toBe(docs.atlas);
    expect(r.chunks[0].matchedBy).toEqual(expect.arrayContaining(["vector", "keyword"]));
  });

  it("finds an exact identifier even when the embedding is unrelated", async () => {
    const r = await hybridSearch({ workspaceId, query: "what is the status of PLAT-412", sourceIds: visible(), access, embedding: vec([100]) });
    expect(r.chunks.map((c) => c.id)).toEqual([chunks.ticket]);
    expect(r.chunks[0].identifierHits).toBe(1);
    expect(r.chunks[0].matchedBy).toContain("identifier");
    expect(r.diagnostics.cutoff).toBeNull(); // nothing passed the vector floor
  });

  it("accepts a full-text match containing every query term", async () => {
    const r = await hybridSearch({ workspaceId, query: "vendor escalation procurement board", sourceIds: visible(), access, embedding: vec([100]) });
    const ids = r.chunks.map((c) => c.id);
    expect(ids).toContain(chunks.keyword);
    expect(ids).toContain(chunks.noembed); // chunks without an embedding are still searchable
  });

  it("answers 'no knowledge' for an unrelated question", async () => {
    const r = await hybridSearch({ workspaceId, query: "holiday party catering menu", sourceIds: visible(), access, embedding: vec([200]) });
    expect(r.chunks).toEqual([]);
    expect(r.diagnostics.vectorCandidates).toBeGreaterThan(0);
  });

  it("falls back to keyword search when the embedding call fails", async () => {
    const r = await hybridSearch({ workspaceId, query: "PLAT-412 vendor contract", sourceIds: visible(), access });
    expect(generateEmbedding).toHaveBeenCalledOnce();
    expect(r.diagnostics.embeddingFailed).toBe(true);
    expect(r.chunks[0].id).toBe(chunks.ticket);
    expect(r.chunks[0].similarity).toBeNull();
  });

  it("restricts to a project's confirmed documents", async () => {
    const project = await prisma.project.create({ data: { workspaceId, name: `Atlas ${tag}` } });
    await prisma.documentProject.create({ data: { documentId: docs.pricing, projectId: project.id, method: "manual", status: "confirmed" } });
    await prisma.documentProject.create({ data: { documentId: docs.atlas, projectId: project.id, method: "ai", status: "suggested" } });
    const r = await hybridSearch({ workspaceId, query: "Atlas launch", sourceIds: visible(), access, projectId: project.id, embedding: vec([0]) });
    expect(r.chunks.map((c) => c.documentId)).toEqual([docs.pricing]);
  });

  it("reranks with the small model when asked and drops passages it scores as irrelevant", async () => {
    rerankPassages.mockImplementation(async (_q: string, passages: { id: string }[]) => {
      const m = new Map<string, number>();
      for (const p of passages) m.set(p.id, p.id === chunks.pricing ? 9 : 1);
      return m;
    });
    const r = await hybridSearch({
      workspaceId,
      query: "Atlas launch timeline",
      sourceIds: visible(), access,
      embedding: vec([0]),
      rerank: { workspaceId, userId: null },
    });
    expect(rerankPassages).toHaveBeenCalledOnce();
    expect(r.diagnostics.reranked).toBe(true);
    expect(r.chunks.map((c) => c.id)).toEqual([chunks.pricing]);
    expect(r.chunks[0].rerankScore).toBe(9);
  });

  it("keeps the fused ranking when the reranker fails", async () => {
    rerankPassages.mockResolvedValue(null);
    const r = await hybridSearch({ workspaceId, query: "Atlas launch timeline", sourceIds: visible(), access, embedding: vec([0]), rerank: { workspaceId } });
    expect(r.diagnostics.reranked).toBe(false);
    expect(r.chunks.length).toBeGreaterThan(1);
  });
});

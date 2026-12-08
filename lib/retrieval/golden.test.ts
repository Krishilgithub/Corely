import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";
import { GOLDEN_DOCUMENTS, GOLDEN_QUESTIONS } from "./golden-set";

// CI has no embedding key: this measures the keyword path, the floor answers fall back to.
vi.mock("@/lib/embeddings", () => ({
  generateEmbedding: vi.fn(async () => {
    throw new Error("no embeddings in tests");
  }),
  EMBEDDING_MODEL: "text-embedding-3-small",
}));
vi.mock("./rerank", () => ({ rerankPassages: vi.fn() }));

/** Every golden question must find its document in the top TOP_K; the mean reciprocal rank must stay at or above MIN_MRR. */
const TOP_K = 3;
const MIN_MRR = 0.8;

describeDb("golden questions find the right document (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { hybridSearch } = await import("./hybrid");
  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  const sourceIds: string[] = [];
  const docIdByKey = new Map<string, string>();

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Golden ${tag}`, slug: `golden-${tag}` } });
    workspaceId = ws.id;
    const u = await prisma.user.create({ data: { workspaceId, email: `golden-${tag}@example.test`, role: "admin" } });
    const sourceByType = new Map<string, string>();
    for (const d of GOLDEN_DOCUMENTS) {
      let sourceId = sourceByType.get(d.source);
      if (!sourceId) {
        sourceId = (await prisma.source.create({ data: { workspaceId, userId: u.id, type: d.source, name: d.source } })).id;
        sourceByType.set(d.source, sourceId);
        sourceIds.push(sourceId);
      }
      const doc = await prisma.document.create({ data: { workspaceId, sourceId, externalId: `${d.key}-${tag}`, title: d.title } });
      docIdByKey.set(d.key, doc.id);
      for (const [i, content] of d.chunks.entries()) {
        await prisma.$executeRaw`
          INSERT INTO document_chunks (id, workspace_id, document_id, source_id, content, chunk_index, metadata)
          VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${doc.id}::uuid, ${sourceId}::uuid, ${`${d.title}. ${content}`}, ${i}, '{}'::jsonb)`;
      }
    }
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { email: `golden-${tag}@example.test` } });
  });

  it(`finds each question's document in the top ${TOP_K}`, async () => {
    const access = { ownedSourceIds: [] as string[], principals: { userId: "", emails: [], domains: [], externalUsers: [] } };
    const misses: string[] = [];
    let reciprocal = 0;
    for (const g of GOLDEN_QUESTIONS) {
      const found = await hybridSearch({ workspaceId, query: g.question, sourceIds, access, limit: 8 });
      const docs = [...new Set(found.chunks.map((c) => c.documentId))];
      const rank = docs.indexOf(docIdByKey.get(g.expect)!) + 1;
      if (rank > 0) reciprocal += 1 / rank;
      if (rank === 0 || rank > TOP_K) misses.push(`"${g.question}" → ${g.expect} at ${rank || "not found"}`);
    }
    const mrr = reciprocal / GOLDEN_QUESTIONS.length;
    console.info(`[golden] ${GOLDEN_QUESTIONS.length} questions, MRR ${mrr.toFixed(3)}, misses: ${misses.length}`);
    expect(misses).toEqual([]);
    expect(mrr).toBeGreaterThanOrEqual(MIN_MRR);
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const llm = vi.hoisted(() => ({ verdict: { belongs: true, confidence: 0.9 } as { belongs: boolean; confidence: number } | null, calls: 0 }));
vi.mock("./memory/llm", async (orig) => ({
  ...(await orig<typeof import("./memory/llm")>()),
  structuredCall: vi.fn(async () => {
    llm.calls++;
    return llm.verdict;
  }),
}));
vi.mock("./anthropic", () => ({ anthropic: {}, hasAnthropicKey: () => true }));
// Projects embed to axis 0; documents' chunks get vectors set per test.
vi.mock("./embeddings", async (orig) => ({
  ...(await orig<typeof import("./embeddings")>()),
  isEmbeddingConfigured: () => true,
  generateEmbedding: vi.fn(async () => unit(0)),
}));
function unit(i: number, j?: number, w = 0): number[] {
  const v = new Array(1536).fill(0);
  if (j === undefined) v[i] = 1;
  else {
    v[i] = Math.sqrt(1 - w * w);
    v[j] = w;
  }
  return v;
}

const { ruleMatch, classifySimilarity, matchChangedDocuments, AI_SUGGEST_SIMILARITY, AI_MIN_SIMILARITY } = await import("./project-matching");
const { describeDb } = await import("./test-utils");
const { prisma } = await import("./db");
const { toVectorLiteral } = await import("./embeddings");
const { createAccessFixture } = await import("./test-access-fixtures");

describe("ruleMatch", () => {
  const project = { name: "Atlas", key: "ATL", aliases: ["Project Nova"] };
  it("title mentions confirm, ticket keys confirm, body mentions only suggest", () => {
    expect(ruleMatch(project, { title: "Atlas launch plan", rawContent: "" })?.match).toMatchObject({ method: "rule", status: "confirmed" });
    expect(ruleMatch(project, { title: "Weekly sync", rawContent: "see ATL-142 for details" })?.match.status).toBe("confirmed");
    expect(ruleMatch(project, { title: "Notes", rawContent: "we discussed project nova today" })?.match.status).toBe("suggested");
  });
  it("matches whole words only, case-insensitively", () => {
    expect(ruleMatch(project, { title: "Atlassian billing", rawContent: "atlases" })).toBeNull();
    expect(ruleMatch(project, { title: "Notes", rawContent: "ATL-x and ATLAS2" })).toBeNull();
    expect(ruleMatch({ name: "Core", key: null, aliases: [] }, { title: "x", rawContent: "core work" })).toBeNull(); // too short to trust
  });
});

describe("classifySimilarity", () => {
  it("suggests clear matches, asks the model about borderline ones, ignores the rest", () => {
    expect(classifySimilarity(AI_SUGGEST_SIMILARITY + 0.01)).toBe("suggest");
    expect(classifySimilarity((AI_SUGGEST_SIMILARITY + AI_MIN_SIMILARITY) / 2)).toBe("ask");
    expect(classifySimilarity(AI_MIN_SIMILARITY - 0.01)).toBe("none");
    expect(classifySimilarity(null)).toBe("none");
    expect(classifySimilarity(Number.NaN)).toBe("none");
  });
});

describeDb("matchChangedDocuments (DB, mocked model and embeddings)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let projectId: string;
  const docs: Record<string, string> = {};

  beforeAll(async () => {
    fx = await createAccessFixture();
    projectId = (await prisma.project.create({ data: { workspaceId: fx.workspace.id, name: "Atlas", key: "ATL" } })).id;
    const add = async (key: string, title: string, vec: number[]) => {
      const d = await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId: key, title, rawContent: `${title} body` } });
      await prisma.$executeRaw`INSERT INTO document_chunks (workspace_id, document_id, source_id, content, chunk_index, embedding)
        VALUES (${fx.workspace.id}::uuid, ${d.id}::uuid, ${fx.sources.adminSlack.id}::uuid, ${title}, 0, ${toVectorLiteral(vec)}::vector)`;
      docs[key] = d.id;
    };
    await add("title", "Atlas kickoff", unit(5));
    await add("close", "Roadmap for the mapping service", unit(0, 1, 0.3)); // sim ≈ 0.95
    await add("border", "Infra budget review", unit(0, 1, Math.sqrt(1 - 0.42 * 0.42))); // sim 0.42
    await add("far", "Lunch menu", unit(7));
    await add("manual", "Atlas but people said no", unit(0));
    await prisma.documentProject.create({ data: { documentId: docs.manual, projectId, method: "manual", status: "rejected" } });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("matches only the given documents, never overrides people, and asks the model only for borderline ones", async () => {
    llm.calls = 0;
    llm.verdict = { belongs: false, confidence: 0.2 };
    const res = await matchChangedDocuments(fx.workspace.id, [docs.title, docs.close, docs.border, docs.far, docs.manual]);
    expect(res.affectedProjects).toContain(projectId);
    const rows = await prisma.documentProject.findMany({ where: { projectId } });
    const by = new Map(rows.map((r) => [r.documentId, r]));
    expect(by.get(docs.title)).toMatchObject({ method: "rule", status: "confirmed" });
    expect(by.get(docs.close)).toMatchObject({ method: "ai", status: "suggested" });
    expect(by.has(docs.border)).toBe(false); // the model said no
    expect(by.has(docs.far)).toBe(false);
    expect(by.get(docs.manual)).toMatchObject({ method: "manual", status: "rejected" });
    expect(llm.calls).toBe(1);

    llm.verdict = { belongs: true, confidence: 0.8 };
    await matchChangedDocuments(fx.workspace.id, [docs.border]);
    expect(await prisma.documentProject.findUnique({ where: { documentId_projectId: { documentId: docs.border, projectId } } })).toMatchObject({ method: "ai", status: "suggested" });
  });

  it("ignores ids from other workspaces", async () => {
    const other = await createAccessFixture();
    try {
      const res = await matchChangedDocuments(other.workspace.id, [docs.title]);
      expect(res.matched).toBe(0);
    } finally {
      await other.cleanup();
    }
  });
});

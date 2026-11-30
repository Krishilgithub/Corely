import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mocked model and embeddings: no network, deterministic answers per test.
const llm = vi.hoisted(() => ({ classify: vi.fn(), extract: vi.fn() }));
vi.mock("./llm", async (orig) => {
  const real = await orig<typeof import("./llm")>();
  return {
    ...real,
    structuredCall: vi.fn(async (call: { model: string; system: string }) =>
      call.system.includes("triage") ? llm.classify() : llm.extract()
    ),
  };
});
vi.mock("@/lib/anthropic", () => ({ anthropic: {}, hasAnthropicKey: () => true }));
vi.mock("@/lib/embeddings", async (orig) => ({
  ...(await orig<typeof import("@/lib/embeddings")>()),
  isEmbeddingConfigured: () => false,
}));
const events = vi.hoisted(() => ({ emitted: [] as Array<{ type: string; payload: Record<string, unknown> }> }));
vi.mock("@/lib/events", () => ({
  emitEvent: vi.fn(async (type: string, payload: Record<string, unknown>) => {
    events.emitted.push({ type, payload });
  }),
}));

const { parseExtraction, dedupeItems, planReconcile, newerOf, extractMemoriesForDocuments } = await import("./extract");
const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { createAccessFixture } = await import("@/lib/test-access-fixtures");

describe("parseExtraction", () => {
  it("keeps valid items and normalises topics and dates", () => {
    const items = parseExtraction({
      items: [
        { type: "decision", title: "Move billing to annual plans.", detail: "Decided by Ana.", topic: "  Pricing Model!! ", date: "2026-03-04", confidence: 0.9 },
        { type: "commitment", title: "Ship SSO by May", detail: "", topic: "sso launch", date: "not a date", confidence: 0.8 },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ type: "decision", title: "Move billing to annual plans", topic: "pricing model", date: "2026-03-04" });
    expect(items[1].date).toBeNull();
  });

  it("drops low confidence, unknown types, secrets and extra facts", () => {
    const fact = (n: number) => ({ type: "fact", title: `Fact ${n}`, detail: "", topic: `t${n}`, date: null, confidence: 0.9 });
    const items = parseExtraction({
      items: [
        { type: "decision", title: "Maybe", detail: "", topic: "x", date: null, confidence: 0.2 },
        { type: "gossip", title: "Nope", detail: "", topic: "x", date: null, confidence: 0.9 },
        { type: "fact", title: "The admin password is hunter2", detail: "", topic: "x", date: null, confidence: 0.9 },
        fact(1), fact(2), fact(3), fact(4),
      ],
    });
    expect(items.map((i) => i.title)).toEqual(["Fact 1", "Fact 2", "Fact 3"]);
  });

  it("survives garbage", () => {
    expect(parseExtraction(null)).toEqual([]);
    expect(parseExtraction({ items: "x" })).toEqual([]);
    expect(parseExtraction({ items: [null, 3, { type: "risk" }] })).toEqual([]);
  });

  it("dedupes the same decision on one topic, keeping the surer one", () => {
    const out = dedupeItems([
      { type: "decision", title: "Use Okta", detail: "", topic: "sso provider", date: null, confidence: 0.6 },
      { type: "decision", title: "We picked Okta for SSO", detail: "", topic: "sso provider", date: null, confidence: 0.9 },
      { type: "risk", title: "Use Okta", detail: "", topic: "sso provider", date: null, confidence: 0.7 },
    ]);
    expect(out).toHaveLength(2);
    expect(out.find((i) => i.type === "decision")?.confidence).toBe(0.9);
  });
});

describe("planReconcile / newerOf", () => {
  const item = (title: string, topic: string | null = null) => ({ type: "decision" as const, title, detail: title, topic, date: null, confidence: 0.9 });
  it("keeps matching items (by title or decision topic), creates new ones and removes the rest", () => {
    const plan = planReconcile(
      [
        { id: "a", type: "decision", title: "Use Okta", content: "Use Okta", badges: ["decision", "topic:sso provider"], embedding: null },
        { id: "b", type: "risk", title: "Old risk", content: "Old risk", badges: ["risk"], embedding: null },
      ],
      [item("Switch to Entra ID", "sso provider"), item("New thing", "other")],
      [null, null]
    );
    expect(plan.keep).toEqual([{ id: "a", item: expect.objectContaining({ title: "Switch to Entra ID" }), changed: true }]);
    expect(plan.create.map((i) => i.title)).toEqual(["New thing"]);
    expect(plan.remove).toEqual(["b"]);
  });

  it("newer decision wins by date, then by recording time", () => {
    const a = { id: "a", occurredAt: new Date("2026-01-01"), createdAt: new Date("2026-02-01") };
    const b = { id: "b", occurredAt: new Date("2026-03-01"), createdAt: new Date("2026-01-01") };
    expect(newerOf(a, b).id).toBe("b");
    expect(newerOf({ ...a, occurredAt: null }, { ...b, occurredAt: null }).id).toBe("a");
  });
});

describeDb("extractMemoriesForDocuments (DB, mocked model)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let docA: string;
  let docB: string;

  beforeAll(async () => {
    fx = await createAccessFixture();
    const doc = (externalId: string, title: string, sourceUpdatedAt: Date) =>
      prisma.document.create({
        data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId, title, rawContent: `${title}: we discussed the pricing model at length and decided.`, sourceUpdatedAt },
      });
    docA = (await doc("pricing-jan", "Pricing call January", new Date("2026-01-10"))).id;
    docB = (await doc("pricing-mar", "Pricing call March", new Date("2026-03-10"))).id;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    events.emitted = [];
    llm.classify.mockResolvedValue({ worthRemembering: true, kinds: ["decision"] });
  });

  it("creates memories with topic, emits memory.created and is idempotent on re-runs", async () => {
    llm.extract.mockResolvedValue({ items: [{ type: "decision", title: "Charge per seat", detail: "Per-seat pricing.", topic: "Pricing model", date: null, confidence: 0.9 }] });
    const first = await extractMemoriesForDocuments(fx.workspace.id, [docA]);
    expect(first).toMatchObject({ processed: 1, created: 1, failed: 0 });
    expect(events.emitted.filter((e) => e.type === "memory.created")).toHaveLength(1);

    const second = await extractMemoriesForDocuments(fx.workspace.id, [docA]);
    expect(second).toMatchObject({ created: 0, updated: 0 });
    const rows = await prisma.orgMemory.findMany({ where: { sourceDocumentId: docA } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "active", type: "decision", authorId: null });
    expect(rows[0].badges).toContain("topic:pricing model");
    expect(rows[0].topic).toBe("pricing model"); // the column, used by dedupe and supersede
  });

  it("a newer decision on the same topic from another document supersedes the old one", async () => {
    llm.extract.mockResolvedValue({ items: [{ type: "decision", title: "Charge per usage instead", detail: "Usage pricing.", topic: "pricing model", date: null, confidence: 0.9 }] });
    const res = await extractMemoriesForDocuments(fx.workspace.id, [docB]);
    expect(res.superseded).toBe(1);
    const old = await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: docA } });
    const fresh = await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: docB } });
    expect(old).toMatchObject({ status: "superseded", supersededBy: fresh.id });
    expect(fresh.status).toBe("active");

    // Re-reading the OLDER document never flips the order back.
    await extractMemoriesForDocuments(fx.workspace.id, [docA]);
    expect((await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: docA } })).status).toBe("superseded");
  });

  it("when a document stops saying something, its memory goes and what it superseded comes back", async () => {
    llm.classify.mockResolvedValue({ worthRemembering: false, kinds: [] });
    const res = await extractMemoriesForDocuments(fx.workspace.id, [docB]);
    expect(res.removed).toBe(1);
    expect(await prisma.orgMemory.count({ where: { sourceDocumentId: docB } })).toBe(0);
    expect((await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: docA } })).status).toBe("active");
  });

  it("deleting a document deletes its extracted memories (no orphaned, everyone-visible rows)", async () => {
    const d = await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.sources.devGmail.id, externalId: "private-mail", title: "Private mail", rawContent: "a private decision about salaries that is long enough" },
    });
    llm.classify.mockResolvedValue({ worthRemembering: true, kinds: ["decision"] });
    llm.extract.mockResolvedValue({ items: [{ type: "decision", title: "Raise salaries", detail: "", topic: "salaries", date: null, confidence: 0.9 }] });
    await extractMemoriesForDocuments(fx.workspace.id, [d.id]);
    expect(await prisma.orgMemory.count({ where: { sourceDocumentId: d.id } })).toBe(1);
    await prisma.document.delete({ where: { id: d.id } });
    expect(await prisma.orgMemory.count({ where: { workspaceId: fx.workspace.id, title: "Raise salaries" } })).toBe(0);
  });

  it("stops at the monthly memory cap without calling the model", async () => {
    await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { settings: { memoryMonthlyCapUsd: 0 } } });
    llm.classify.mockClear();
    const res = await extractMemoriesForDocuments(fx.workspace.id, [docA, docB]);
    expect(res.processed).toBe(0);
    expect(res.stoppedReason).toMatch(/turned off/);
    expect(res.remaining).toEqual([docA, docB]);
    expect(llm.classify).not.toHaveBeenCalled();
    await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { settings: {} } });
  });

  it("ignores documents of other workspaces", async () => {
    const other = await createAccessFixture();
    try {
      const res = await extractMemoriesForDocuments(other.workspace.id, [docA]);
      expect(res.processed).toBe(0);
    } finally {
      await other.cleanup();
    }
  });
});

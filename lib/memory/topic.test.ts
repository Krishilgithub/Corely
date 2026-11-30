/** OrgMemory.topic is a real column: written on extraction and manual saves, used by dedupe, supersede and history. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/embeddings", async (orig) => ({ ...(await orig<typeof import("@/lib/embeddings")>()), isEmbeddingConfigured: () => false }));
vi.mock("@/lib/events", () => ({ emitEvent: vi.fn(async () => {}) }));

const { planReconcile, applySupersede } = await import("./extract");
const { memoryTopic } = await import("./types");
const { describeDb } = await import("@/lib/test-utils");

describe("memoryTopic / planReconcile with the topic column", () => {
  it("reads the column first and falls back to the legacy badge", () => {
    expect(memoryTopic({ topic: "pricing model", badges: ["topic:old"] })).toBe("pricing model");
    expect(memoryTopic({ topic: null, badges: ["decision", "topic:sso provider"] })).toBe("sso provider");
    expect(memoryTopic({ badges: [] })).toBeNull();
  });

  it("matches a previous decision by its topic column (no badge needed)", () => {
    const plan = planReconcile(
      [{ id: "a", type: "decision", title: "Use Okta", content: "Use Okta", badges: ["decision"], topic: "sso provider", embedding: null }],
      [{ type: "decision", title: "Switch to Entra ID", detail: "x", topic: "sso provider", date: null, confidence: 0.9 }],
      [null]
    );
    expect(plan.keep.map((k) => k.id)).toEqual(["a"]);
    expect(plan.create).toEqual([]);
  });
});

describeDb("topic column (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { createAccessFixture } = await import("@/lib/test-access-fixtures");
  const { afterMemorySaved } = await import("./manual");
  const { decisionHistory } = await import("./search");
  const { memoryScopeFor } = await import("./access");
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;

  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const create = (data: { title: string; badges?: string[]; topic?: string | null; occurredAt?: Date; authorId?: string | null }) =>
    prisma.orgMemory.create({
      data: {
        workspaceId: fx.workspace.id, category: "decision", type: "decision", title: data.title, content: data.title,
        badges: data.badges ?? ["decision"], topic: data.topic ?? null, sourceName: "Test", status: "active",
        occurredAt: data.occurredAt ?? new Date(), authorId: data.authorId ?? null,
      },
    });

  it("a manual save writes the topic column from the topic the person gave (and clears it when removed)", async () => {
    const m = await create({ title: "Manual", badges: ["decision", "topic:launch date"], authorId: fx.users.admin.id });
    await afterMemorySaved(m, { created: true, userId: fx.users.admin.id, supersede: false });
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: m.id } })).topic).toBe("launch date");
    await prisma.orgMemory.update({ where: { id: m.id }, data: { badges: ["decision"] } });
    await afterMemorySaved(m, { created: false, userId: fx.users.admin.id, supersede: false });
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: m.id } })).topic).toBeNull();
  });

  it("supersede compares the topic column", async () => {
    const old = await create({ title: "Annual billing", topic: "billing cadence", occurredAt: new Date("2026-01-01") });
    const fresh = await create({ title: "Monthly billing", topic: "billing cadence", occurredAt: new Date("2026-04-01") });
    const other = await create({ title: "Other topic", topic: "hiring plan", occurredAt: new Date("2025-01-01") });
    expect(await applySupersede(fresh.id, null)).toBe(1);
    expect(await prisma.orgMemory.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: "superseded", supersededBy: fresh.id });
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("active");

    const user = await prisma.user.findUniqueOrThrow({ where: { id: fx.users.admin.id }, include: { workspaceRole: true } });
    const history = await decisionHistory(await memoryScopeFor(user), fresh.id);
    expect(history?.topic).toBe("billing cadence");
    expect(history?.entries.map((e) => e.id).sort()).toEqual([old.id, fresh.id].sort());
  });
});

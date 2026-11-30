/**
 * Admin memory governance (memory:manage): permission gating, private-memory hiding, redaction of
 * memories from documents the admin can't open, edits that re-embed + audit + survive re-extraction,
 * bulk delete and "forget everything learned from …" counts. DB tests with a mocked model and embeddings.
 */
import { createHash } from "crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

// Deterministic embeddings: one pseudo-random unit vector per text (different texts are ~orthogonal).
function fakeVector(text: string): number[] {
  const out: number[] = [];
  let seed = createHash("sha256").update(text).digest().readUInt32LE(0) || 1;
  for (let i = 0; i < 1536; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    out.push(seed / 2 ** 32 - 0.5);
  }
  return out;
}
const emb = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/embeddings", async (orig) => ({
  ...(await orig<typeof import("@/lib/embeddings")>()),
  isEmbeddingConfigured: () => true,
  generateEmbedding: vi.fn(async (text: string) => {
    emb.calls.push(text);
    return fakeVector(text);
  }),
  generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(fakeVector)),
}));
const llm = vi.hoisted(() => ({ classify: vi.fn(), extract: vi.fn() }));
vi.mock("@/lib/memory/llm", async (orig) => ({
  ...(await orig<typeof import("@/lib/memory/llm")>()),
  structuredCall: vi.fn(async (call: { system: string }) => (call.system.includes("triage") ? llm.classify() : llm.extract())),
}));
vi.mock("@/lib/anthropic", () => ({ anthropic: {}, hasAnthropicKey: () => true }));
vi.mock("@/lib/events", () => ({ emitEvent: vi.fn(async () => undefined) }));

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { DefaultRoles, FeaturePermissions } = await import("@/lib/rbac");
const list = await import("./route");
const one = await import("./[id]/route");
const bulk = await import("./bulk/route");
const forget = await import("./forget/route");
const extraction = await import("./extraction/route");
const { extractMemoriesForDocuments } = await import("@/lib/memory/extract");

const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://test${url}`, init);
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("memory:manage permission", () => {
  it("is held by the Admin default role only, and kept out of Permissions (legacy admin check)", () => {
    expect(FeaturePermissions.MEMORY_MANAGE).toBe("memory:manage");
    expect(DefaultRoles.ADMIN.permissions).toContain("memory:manage");
    for (const role of [DefaultRoles.DEVELOPER, DefaultRoles.PRODUCT_MANAGER, DefaultRoles.VIEWER]) {
      expect(role.permissions).not.toContain("memory:manage");
    }
  });
});

describeDb("admin memory governance (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let restrictedSource: { id: string };
  let restrictedDoc: string;
  let openDoc: string;
  let devPrivate: string;
  let adminPrivate: string;
  let fromRestricted: string;
  let fromMailbox: string;

  const mem = (data: Record<string, unknown>) =>
    prisma.orgMemory.create({ data: { workspaceId: fx.workspace.id, category: "decision", type: "decision", sourceName: "x", content: "c", title: "t", ...data } as never });

  beforeAll(async () => {
    fx = await createAccessFixture();
    // Shared with everyone, but one document is restricted in its tool to someone else.
    restrictedSource = await prisma.source.create({ data: { workspaceId: fx.workspace.id, userId: fx.users.dev.id, type: "google_drive", name: "Dev Drive", config: { permissions: "everyone" }, status: "synced" } });
    restrictedDoc = (await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: restrictedSource.id, externalId: "hr", title: "HR salaries 2026", rawContent: "x", aclMode: "restricted" } })).id;
    await prisma.documentAccess.create({ data: { documentId: restrictedDoc, principalType: "email", principalId: fx.users.dev.email } });
    openDoc = (await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId: "open", title: "Pricing thread", rawContent: "We discussed the pricing model at length and decided to charge per seat." } })).id;

    devPrivate = (await mem({ title: "Dev private note", content: "only dev", authorId: fx.users.dev.id, visibility: "private" })).id;
    adminPrivate = (await mem({ title: "Admin private note", content: "only admin", authorId: fx.users.admin.id, visibility: "private" })).id;
    fromRestricted = (await mem({ title: "Raise salaries by 7%", content: "Confidential salary decision", sourceDocumentId: restrictedDoc, sourceName: "Dev Drive", confidence: 0.6 })).id;
    fromMailbox = (await mem({ title: "Mailbox decision", content: "from a private mailbox", sourceDocumentId: fx.docs.devGmail, sourceName: "Dev mailbox", confidence: 0.9 })).id;
    await mem({ title: "Team picked Postgres", content: "Hand written", authorId: fx.users.dev.id });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    emb.calls = [];
  });

  it("non-admins get 403 on every admin endpoint, signed-out callers 401", async () => {
    for (const who of [fx.users.dev, fx.users.viewer, fx.users.finance]) {
      actAs(who);
      expect((await list.GET(req("/api/admin/memory"))).status).toBe(403);
      expect((await one.PATCH(req(`/api/admin/memory/${fromMailbox}`, json("PATCH", { status: "archived" })), idCtx(fromMailbox))).status).toBe(403);
      expect((await one.DELETE(req(`/api/admin/memory/${fromMailbox}`, { method: "DELETE" }), idCtx(fromMailbox))).status).toBe(403);
      expect((await bulk.POST(req("/api/admin/memory/bulk", json("POST", { action: "delete", ids: [fromMailbox] })))).status).toBe(403);
      expect((await forget.POST(req("/api/admin/memory/forget", json("POST", { sourceId: fx.sources.adminSlack.id })))).status).toBe(403);
      expect((await extraction.PUT(req("/api/admin/memory/extraction", json("PUT", { sourceId: fx.sources.adminSlack.id, enabled: false })))).status).toBe(403);
    }
    actAs(null);
    expect((await list.GET(req("/api/admin/memory"))).status).toBe(401);
    expect(await prisma.orgMemory.count({ where: { id: fromMailbox } })).toBe(1);
  });

  it("lists everything except other people's private memories, which are only counted", async () => {
    actAs(fx.users.admin);
    const body = (await (await list.GET(req("/api/admin/memory?limit=100"))).json()).data;
    const ids = body.memories.map((m: { id: string }) => m.id);
    expect(ids).toContain(adminPrivate);
    expect(ids).not.toContain(devPrivate);
    expect(body.facets.hiddenPrivate).toBe(1);
    expect(body.facets.total).toBe(4);
    expect(body.facets.extracted).toBe(2);
    expect(body.facets.manual).toBe(2);
    // Others' private memories can't be edited or deleted by the admin, alone or in bulk.
    expect((await one.PATCH(req("/x", json("PATCH", { status: "archived" })), idCtx(devPrivate))).status).toBe(404);
    expect((await one.DELETE(req("/x", { method: "DELETE" }), idCtx(devPrivate))).status).toBe(404);
    const b = (await (await bulk.POST(req("/x", json("POST", { action: "delete", ids: [devPrivate] })))).json()).data;
    expect(b).toMatchObject({ count: 0, skipped: 1 });
    expect(await prisma.orgMemory.count({ where: { id: devPrivate } })).toBe(1);
  });

  it("redacts memories from documents the admin can't open, and search can't reach their text", async () => {
    actAs(fx.users.admin);
    const body = (await (await list.GET(req("/api/admin/memory?limit=100"))).json()).data;
    const row = body.memories.find((m: { id: string }) => m.id === fromRestricted);
    expect(row).toMatchObject({ redacted: true, title: null, content: null, topic: null, badges: [], origin: "extracted" });
    expect(row.document).toMatchObject({ id: restrictedDoc, title: null, url: null });
    expect(JSON.stringify(row)).not.toMatch(/salar/i);
    // The admin administers sources (sources:manage), so the source's name is shown, never its text.
    expect(body.memories.find((m: { id: string }) => m.id === fromMailbox)).toMatchObject({ redacted: true, title: null, sourceName: "Dev mailbox" });
    expect(body.facets.redacted).toBe(2);

    // A memory steward without sources:manage doesn't even learn the name of someone's private source.
    const stewardRole = await prisma.workspaceRole.create({ data: { workspaceId: fx.workspace.id, name: "Memory steward", permissions: ["memory:read", "memory:manage"] } });
    const steward = await prisma.user.create({ data: { workspaceId: fx.workspace.id, email: `steward-${fx.workspace.id}@example.test`, name: "Steward", roleId: stewardRole.id } });
    actAs(steward);
    const asSteward = (await (await list.GET(req("/api/admin/memory?limit=100"))).json()).data;
    expect(asSteward.memories.find((m: { id: string }) => m.id === fromMailbox)).toMatchObject({ redacted: true, sourceName: "A private source", source: { name: "A private source", type: "gmail" } });
    expect(asSteward.facets.hiddenPrivate).toBe(2);
    actAs(fx.users.admin);

    for (const q of ["salar", "Confidential", "HR salaries"]) {
      const hits = (await (await list.GET(req(`/api/admin/memory?q=${encodeURIComponent(q)}`))).json()).data;
      expect(hits.total).toBe(0);
    }
    // Low-confidence filter still finds it (metadata only).
    const low = (await (await list.GET(req("/api/admin/memory?lowConfidence=1"))).json()).data;
    expect(low.memories.map((m: { id: string }) => m.id)).toEqual([fromRestricted]);

    // Text edits are refused; archiving is allowed.
    const edit = await one.PATCH(req("/x", json("PATCH", { title: "peek" })), idCtx(fromRestricted));
    expect(edit.status).toBe(403);
    const arch = await one.PATCH(req("/x", json("PATCH", { status: "archived" })), idCtx(fromRestricted));
    expect(arch.status).toBe(200);
    const after = await prisma.orgMemory.findUniqueOrThrow({ where: { id: fromRestricted } });
    expect(after).toMatchObject({ status: "archived", title: "Raise salaries by 7%", editedById: fx.users.admin.id });

    // The document's owner sees it in full (they are not an admin, so through the normal route they would).
    expect((await prisma.orgMemory.findMany({ where: { sourceDocumentId: restrictedDoc } })).length).toBe(1);
  });

  it("an edit re-embeds, stamps editedBy/editedAt, audits field names only, and re-extraction never overwrites it", async () => {
    llm.classify.mockResolvedValue({ worthRemembering: true, kinds: ["decision", "fact"] });
    llm.extract.mockResolvedValue({
      items: [
        { type: "decision", title: "Charge per seat", detail: "Per-seat pricing.", topic: "pricing model", date: null, confidence: 0.9 },
        { type: "fact", title: "Billing runs on Stripe", detail: "Stripe handles billing.", topic: "billing provider", date: null, confidence: 0.9 },
      ],
    });
    await extractMemoriesForDocuments(fx.workspace.id, [openDoc]);
    const decision = await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: openDoc, type: "decision" } });
    const fact = await prisma.orgMemory.findFirstOrThrow({ where: { sourceDocumentId: openDoc, type: "fact" } });

    actAs(fx.users.admin);
    emb.calls = [];
    const res = await one.PATCH(
      req("/x", json("PATCH", { title: "Charge per seat, annual only", content: "Corrected by finance: annual per-seat plans only.", category: "fact" })),
      idCtx(decision.id)
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ changed: ["title", "content", "category"], embedded: true });
    expect(emb.calls).toEqual(["fact: Charge per seat, annual only. Corrected by finance: annual per-seat plans only."]);
    const [{ has }] = await prisma.$queryRaw<Array<{ has: boolean }>>`SELECT embedding IS NOT NULL AS has FROM org_memories WHERE id = ${decision.id}::uuid`;
    expect(has).toBe(true);
    const edited = await prisma.orgMemory.findUniqueOrThrow({ where: { id: decision.id } });
    expect(edited.editedById).toBe(fx.users.admin.id);
    expect(edited.editedAt).toBeInstanceOf(Date);
    expect((edited.badges as string[]).some((b) => b.startsWith("orig:"))).toBe(true);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, action: "memory.update", targetId: decision.id } });
    expect(JSON.parse(audit.details)).toMatchObject({ via: "admin", fields: ["title", "content", "category"] });
    expect(audit.details).not.toMatch(/annual|Corrected|seat/i);

    // The document is re-read and still says the original thing (worded a little differently): the
    // corrected row stays as the admin left it and the uncorrected version is not added back.
    llm.extract.mockResolvedValue({
      items: [
        { type: "decision", title: "Charge per seat", detail: "Per-seat pricing, reconfirmed.", topic: "pricing model", date: null, confidence: 0.95 },
        { type: "fact", title: "Billing runs on Stripe", detail: "Stripe handles billing and invoices.", topic: "billing provider", date: null, confidence: 0.9 },
      ],
    });
    const second = await extractMemoriesForDocuments(fx.workspace.id, [openDoc]);
    expect(second).toMatchObject({ created: 0, removed: 0, failed: 0 });
    const kept = await prisma.orgMemory.findUniqueOrThrow({ where: { id: decision.id } });
    expect(kept).toMatchObject({ title: "Charge per seat, annual only", content: "Corrected by finance: annual per-seat plans only.", category: "fact", status: "active" });
    // The unedited fact was updated as usual.
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: fact.id } })).content).toBe("Stripe handles billing and invoices.");

    // A newer decision on the same topic from another document does not supersede the corrected one.
    await prisma.orgMemory.update({ where: { id: decision.id }, data: { type: "decision", category: "decision" } });
    const newer = await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId: "newer", title: "Pricing update", rawContent: "We switched to usage pricing after a long discussion.", sourceUpdatedAt: new Date(Date.now() + 86_400_000) },
    });
    llm.extract.mockResolvedValue({ items: [{ type: "decision", title: "Charge per usage", detail: "Usage pricing.", topic: "pricing model", date: null, confidence: 0.9 }] });
    await extractMemoriesForDocuments(fx.workspace.id, [newer.id]);
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: decision.id } })).status).toBe("active");

    // When the document stops saying it, the corrected row still stays; the unedited fact goes.
    llm.classify.mockResolvedValue({ worthRemembering: false, kinds: [] });
    const third = await extractMemoriesForDocuments(fx.workspace.id, [openDoc]);
    expect(third.removed).toBe(1);
    expect(await prisma.orgMemory.count({ where: { id: decision.id } })).toBe(1);
    expect(await prisma.orgMemory.count({ where: { id: fact.id } })).toBe(0);
  });

  it("a normal member's edit on the Memory page also protects the row", async () => {
    const { PATCH } = await import("../../memory/route");
    const row = await mem({ title: "Use Okta", content: "SSO via Okta", sourceDocumentId: openDoc, sourceName: "Company Slack", badges: ["decision", "topic:sso"] });
    actAs(fx.users.dev);
    const res = await PATCH(req(`/api/memory?id=${row.id}`, json("PATCH", { content: "SSO via Okta (confirmed)", badges: ["security"] })));
    expect(res.status).toBe(200);
    const after = await prisma.orgMemory.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.editedById).toBe(fx.users.dev.id);
    expect(after.badges).toEqual(expect.arrayContaining(["security", "topic:sso"]));
    expect((after.badges as string[]).some((b) => b.startsWith("orig:"))).toBe(false); // title unchanged: no key needed
    await prisma.orgMemory.delete({ where: { id: row.id } });
  });

  it("bulk delete and archive report counts; deleting a decision brings back what it superseded", async () => {
    actAs(fx.users.admin);
    const a = await mem({ title: "Old plan", status: "superseded" });
    const b = await mem({ title: "New plan" });
    await prisma.orgMemory.update({ where: { id: a.id }, data: { supersededBy: b.id } });
    const c = await mem({ title: "Something else" });

    const arch = (await (await bulk.POST(req("/x", json("POST", { action: "archive", ids: [c.id, devPrivate] })))).json()).data;
    expect(arch).toMatchObject({ count: 1, skipped: 1 });
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("archived");

    const del = (await (await bulk.POST(req("/x", json("POST", { action: "delete", ids: [b.id, c.id, devPrivate] })))).json()).data;
    expect(del).toMatchObject({ count: 2, skipped: 1 });
    expect(await prisma.orgMemory.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: "active", supersededBy: null });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, action: "memory.bulk_delete" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.details)).toEqual({ requested: 3, deleted: 2, skipped: 1 });

    expect((await bulk.POST(req("/x", json("POST", { action: "delete", ids: [] })))).status).toBe(400);
    await prisma.orgMemory.delete({ where: { id: a.id } });
  });

  it("forget by source deletes only extracted memories, can stop future extraction, and resume", async () => {
    actAs(fx.users.admin);
    const doc2 = await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.sources.adminSlack.id, externalId: "doc2", title: "Roadmap", rawContent: "The roadmap was decided after a long planning meeting with everyone." } });
    await mem({ title: "Extracted 1", sourceDocumentId: doc2.id });
    await mem({ title: "Extracted 2", sourceDocumentId: doc2.id, editedAt: new Date(), editedById: fx.users.admin.id });
    const cites = await mem({ title: "Written by a person, cites it", sourceDocumentId: doc2.id, authorId: fx.users.dev.id });
    const before = await prisma.orgMemory.count({ where: { authorId: null, sourceDocument: { sourceId: fx.sources.adminSlack.id } } });

    const res = (await (await forget.POST(req("/x", json("POST", { sourceId: fx.sources.adminSlack.id, stopFuture: true })))).json()).data;
    expect(res).toMatchObject({ deleted: before, stopped: true });
    expect(before).toBeGreaterThanOrEqual(2);
    expect(await prisma.orgMemory.count({ where: { authorId: null, sourceDocument: { sourceId: fx.sources.adminSlack.id } } })).toBe(0);
    expect(await prisma.orgMemory.count({ where: { id: cites.id } })).toBe(1);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, action: "memory.forget_source" } });
    expect(JSON.parse(audit.details)).toMatchObject({ deleted: before, stopFuture: true });

    // Extraction is now off for the source: no model call, nothing created.
    llm.classify.mockClear();
    llm.classify.mockResolvedValue({ worthRemembering: true, kinds: ["decision"] });
    llm.extract.mockResolvedValue({ items: [{ type: "decision", title: "Ship in May", detail: "", topic: "launch", date: null, confidence: 0.9 }] });
    const skipped = await extractMemoriesForDocuments(fx.workspace.id, [doc2.id]);
    expect(skipped).toMatchObject({ processed: 0, skipped: 1, created: 0 });
    expect(llm.classify).not.toHaveBeenCalled();
    const facet = (await (await list.GET(req("/api/admin/memory"))).json()).data.facets.sources.find((s: { id: string }) => s.id === fx.sources.adminSlack.id);
    expect(facet).toMatchObject({ extractionOff: true });

    // Resume; then stop just one document.
    expect((await extraction.PUT(req("/x", json("PUT", { sourceId: fx.sources.adminSlack.id, enabled: true })))).status).toBe(200);
    expect((await extraction.PUT(req("/x", json("PUT", { documentId: doc2.id, enabled: false })))).status).toBe(200);
    expect((await extractMemoriesForDocuments(fx.workspace.id, [doc2.id])).skipped).toBe(1);
    expect((await extraction.PUT(req("/x", json("PUT", { documentId: doc2.id, enabled: true })))).status).toBe(200);
    expect((await extractMemoriesForDocuments(fx.workspace.id, [doc2.id])).created).toBe(1);
    const cfg = (await prisma.source.findUniqueOrThrow({ where: { id: fx.sources.adminSlack.id } })).config as Record<string, unknown>;
    expect(cfg.memoryExtraction).toBeUndefined();
    expect(cfg.memoryExtractionOffDocuments).toEqual([]);

    // Forget one document.
    const one1 = (await (await forget.POST(req("/x", json("POST", { documentId: doc2.id })))).json()).data;
    expect(one1).toMatchObject({ deleted: 1, stopped: false });

    // Other workspaces' sources are not found; both ids at once is a bad request.
    const other = await createAccessFixture();
    try {
      expect((await forget.POST(req("/x", json("POST", { sourceId: other.sources.adminSlack.id })))).status).toBe(404);
    } finally {
      await other.cleanup();
    }
    expect((await forget.POST(req("/x", json("POST", { sourceId: fx.sources.adminSlack.id, documentId: doc2.id })))).status).toBe(400);
  });

  it("filters by origin, author, status and date", async () => {
    actAs(fx.users.admin);
    const archivedRow = await mem({ title: "Archived one", status: "archived" });
    const get = async (qs: string) => (await (await list.GET(req(`/api/admin/memory?${qs}`))).json()).data;
    const manual = await get("origin=manual&limit=100");
    expect(manual.memories.every((m: { origin: string }) => m.origin === "manual")).toBe(true);
    const byDev = await get(`author=${fx.users.dev.id}`);
    expect(byDev.memories.map((m: { title: string }) => m.title)).toContain("Team picked Postgres");
    expect(byDev.memories.find((m: { author: { name: string } }) => m.author)?.author.name).toBe(fx.users.dev.name);
    const archived = await get("status=archived");
    expect(archived.memories.map((m: { id: string }) => m.id)).toContain(archivedRow.id);
    expect(archived.memories.every((m: { status: string }) => m.status === "archived")).toBe(true);
    const future = await get(`from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`);
    expect(future.total).toBe(0);
    expect((await list.GET(req("/api/admin/memory?author=not-a-user"))).status).toBe(400);
  });
});

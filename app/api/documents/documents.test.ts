import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
// Plan limits are tested in lib/billing; the fixture workspace (free plan) has more sources than it allows.
process.env.BILLING_ENFORCEMENT = "off";

// The real pipeline chunks and embeds (agent A3). Here it only writes the document row, so
// the routes' permission logic is tested without an embedding provider.
const pipeline = vi.hoisted(() => ({ fail: false }));
vi.mock("@/modules/sources/pipeline", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    upsertDocument: vi.fn(async (input: { sourceId: string; externalId: string; title: string; content: string; fileType?: string }) => {
      const source = await prisma.source.findUniqueOrThrow({ where: { id: input.sourceId } });
      const doc = await prisma.document.create({
        data: {
          workspaceId: source.workspaceId,
          sourceId: input.sourceId,
          externalId: input.externalId,
          title: input.title,
          fileType: input.fileType,
          rawContent: input.content,
          indexStatus: pipeline.fail ? "failed" : "indexed",
        },
      });
      return { documentId: doc.id, status: pipeline.fail ? "failed" : "added" };
    }),
    deleteDocumentById: vi.fn(async (id: string) => {
      await prisma.document.deleteMany({ where: { id } });
    }),
  };
});

const { GET: listDocuments, POST: createDocument } = await import("./route");
const { GET: getDocument, DELETE: deleteDocument } = await import("./[documentId]/route");
const { POST: upload } = await import("../sources/upload/route");

const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://test${url}`, init);
const ctx = (documentId: string) => ({ params: Promise.resolve({ documentId }) });

describeDb("/api/documents access (DB)", () => {
  let fx: AccessFixture;
  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => {
    pipeline.fail = false;
  });

  it("requires a signed-in user", async () => {
    actAs(null);
    expect((await listDocuments(req("/api/documents"))).status).toBe(401);
  });

  it("lists only visible sources' documents and never returns rawContent", async () => {
    actAs(fx.users.admin);
    const res = await listDocuments(req("/api/documents"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = new Set(body.data.documents.map((d: { id: string }) => d.id));
    expect(ids.has(fx.docs.adminSlack)).toBe(true);
    expect(ids.has(fx.docs.devGmail)).toBe(false);
    expect(ids.has(fx.docs.devNotionPrivate)).toBe(false);
    expect(JSON.stringify(body)).not.toContain("SECRET CONTENT");
    for (const d of body.data.documents) expect(d).not.toHaveProperty("rawContent");
  });

  it("asking for another person's private source returns nothing", async () => {
    actAs(fx.users.admin);
    const res = await listDocuments(req(`/api/documents?sourceId=${fx.sources.devGmail.id}`));
    expect((await res.json()).data.documents).toEqual([]);
  });

  it("paginates with limit and cursor", async () => {
    actAs(fx.users.dev);
    const first = await (await listDocuments(req("/api/documents?limit=2"))).json();
    expect(first.data.documents).toHaveLength(2);
    expect(first.data.hasMore).toBe(true);
    const second = await (await listDocuments(req(`/api/documents?limit=2&cursor=${first.data.nextCursor}`))).json();
    const overlap = second.data.documents.filter((d: { id: string }) => first.data.documents.some((f: { id: string }) => f.id === d.id));
    expect(overlap).toEqual([]);
  });

  it("pages with limit and offset and reports the total", async () => {
    actAs(fx.users.dev);
    const all = await (await listDocuments(req("/api/documents?limit=500"))).json();
    const first = await (await listDocuments(req("/api/documents?limit=2&offset=0"))).json();
    const second = await (await listDocuments(req("/api/documents?limit=2&offset=2"))).json();
    expect(first.data.total).toBe(all.data.documents.length);
    expect(second.data.total).toBe(all.data.documents.length);
    expect(first.data.documents.map((d: { id: string }) => d.id)).toEqual(all.data.documents.slice(0, 2).map((d: { id: string }) => d.id));
    expect(second.data.documents.map((d: { id: string }) => d.id)).toEqual(all.data.documents.slice(2, 4).map((d: { id: string }) => d.id));
    // Without offset the response stays as before (no total).
    expect(all.data).not.toHaveProperty("total");
  });

  it("GET one document checks visibility (404 for someone else's mailbox)", async () => {
    actAs(fx.users.admin);
    expect((await getDocument(req("/x"), ctx(fx.docs.devGmail))).status).toBe(404);
    actAs(fx.users.dev);
    const own = await getDocument(req("/x?content=true"), ctx(fx.docs.devGmail));
    expect(own.status).toBe(200);
    expect((await own.json()).data.document.rawContent).toContain("SECRET CONTENT");
    const meta = await (await getDocument(req("/x"), ctx(fx.docs.devGmail))).json();
    expect(meta.data.document).not.toHaveProperty("rawContent");
  });

  it("POST needs sources:write and a source the caller manages", async () => {
    const body = (sourceId: string) => ({ method: "POST", body: JSON.stringify({ sourceId, title: "Note", rawContent: "hello" }) });

    actAs(fx.users.viewer);
    expect((await createDocument(req("/api/documents", body(fx.sources.adminSlack.id)))).status).toBe(403);

    actAs(fx.users.dev);
    // Visible but not theirs: refused.
    expect((await createDocument(req("/api/documents", body(fx.sources.adminSlack.id)))).status).toBe(403);
    // Not visible: looks missing.
    expect((await createDocument(req("/api/documents", body(fx.sources.adminLegacyRestricted.id)))).status).toBe(404);
    // Their own source: indexed through the pipeline.
    const ok = await createDocument(req("/api/documents", body(fx.sources.devNotionPrivate.id)));
    expect(ok.status).toBe(201);
    const created = (await ok.json()).data.document;
    expect(created.title).toBe("Note");
    expect(created).not.toHaveProperty("rawContent");
    const src = await prisma.source.findUniqueOrThrow({ where: { id: fx.sources.devNotionPrivate.id } });
    expect(src.itemsIndexed).toBe(await prisma.document.count({ where: { sourceId: src.id } }));
  });

  it("POST reports a failed index and leaves nothing behind", async () => {
    actAs(fx.users.dev);
    pipeline.fail = true;
    const before = await prisma.document.count({ where: { sourceId: fx.sources.devNotionPrivate.id } });
    const res = await createDocument(
      req("/api/documents", { method: "POST", body: JSON.stringify({ sourceId: fx.sources.devNotionPrivate.id, title: "X", rawContent: "y" }) }),
    );
    expect(res.status).toBe(502);
    expect(await prisma.document.count({ where: { sourceId: fx.sources.devNotionPrivate.id } })).toBe(before);
  });

  it("DELETE needs sources:write and the right to manage the source", async () => {
    actAs(fx.users.viewer);
    expect((await deleteDocument(req("/x"), ctx(fx.docs.adminSlack))).status).toBe(403);
    actAs(fx.users.dev);
    expect((await deleteDocument(req("/x"), ctx(fx.docs.adminSlack))).status).toBe(403);
    expect((await deleteDocument(req("/x"), ctx(fx.docs.adminLegacyRestricted))).status).toBe(404);
    actAs(fx.users.admin);
    // sources:manage, and the source is visible to them.
    expect((await deleteDocument(req("/x"), ctx(fx.docs.adminSlack))).status).toBe(200);
    expect(await prisma.document.findUnique({ where: { id: fx.docs.adminSlack } })).toBeNull();
  });

  it("upload needs sources:write", async () => {
    const form = () => {
      const f = new FormData();
      f.set("file", new File(["quarterly plan text"], "plan.txt", { type: "text/plain" }));
      return { method: "POST", body: f };
    };
    actAs(fx.users.viewer);
    expect((await upload(req("/api/sources/upload", form()))).status).toBe(403);
    actAs(fx.users.dev);
    const ok = await upload(req("/api/sources/upload", form()));
    expect(ok.status).toBe(200);
    const bucket = await prisma.source.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, type: "manual_upload" } });
    expect(bucket.itemsIndexed).toBe(1);
  });
});

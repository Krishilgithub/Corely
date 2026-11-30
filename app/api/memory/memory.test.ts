import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const memory = await import("./route");
const { GET: contextStats } = await import("../context-stats/route");
const { GET: listSources } = await import("../sources/route");
const { POST: saveConfig } = await import("../sources/[sourceId]/config/route");
const { DELETE: deleteSource } = await import("../sources/[sourceId]/route");

const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://test${url}`, init);
const src = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) });

describeDb("memories, sources list and source settings respect visibility (DB)", () => {
  let fx: AccessFixture;
  let fromMailbox: string;
  let manual: string;

  beforeAll(async () => {
    fx = await createAccessFixture();
    const m = (title: string, sourceDocumentId: string | null) =>
      prisma.orgMemory.create({ data: { workspaceId: fx.workspace.id, category: "decision", title, content: title, sourceName: "x", sourceDocumentId } });
    fromMailbox = (await m("From dev mailbox", fx.docs.devGmail)).id;
    manual = (await m("Hand written", null)).id;
    await m("From Slack", fx.docs.adminSlack);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("memories extracted from a private source are hidden from others", async () => {
    actAs(fx.users.finance);
    const body = await (await memory.GET(req("/api/memory?limit=100"))).json();
    const titles = body.data.memories.map((x: { title: string }) => x.title);
    expect(titles).toContain("Hand written");
    expect(titles).toContain("From Slack");
    expect(titles).not.toContain("From dev mailbox");
    expect(body.data.stats.total).toBe(2);

    // Search can't reach it either, and it can't be edited or deleted.
    const search = await (await memory.GET(req("/api/memory?q=mailbox"))).json();
    expect(search.data.memories).toEqual([]);

    actAs(fx.users.admin);
    const del = await memory.DELETE(req(`/api/memory?id=${fromMailbox}`, { method: "DELETE" }));
    expect(del.status).toBe(404);

    actAs(fx.users.dev);
    const own = await (await memory.GET(req("/api/memory?q=mailbox"))).json();
    expect(own.data.memories.map((x: { id: string }) => x.id)).toEqual([fromMailbox]);
    expect(manual).toBeTruthy();
  });

  it("saving and editing a memory writes the topic column", async () => {
    actAs(fx.users.admin);
    const created = await (
      await memory.POST(req("/api/memory", { method: "POST", body: JSON.stringify({ category: "decision", title: "Ship in March", content: "Launch moves to March", topic: "Launch Date" }) }))
    ).json();
    const id = created.data.memory?.id ?? created.data.id;
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id } })).topic).toBe("launch date");
    const listed = (await (await memory.GET(req("/api/memory?q=March"))).json()).data.memories.find((x: { id: string }) => x.id === id);
    expect(listed.topic).toBe("launch date");

    await memory.PATCH(req(`/api/memory?id=${id}`, { method: "PATCH", body: JSON.stringify({ topic: null }) }));
    expect((await prisma.orgMemory.findUniqueOrThrow({ where: { id } })).topic).toBeNull();
    await prisma.orgMemory.delete({ where: { id } });
  });

  it("context counts are from the caller's point of view", async () => {
    actAs(fx.users.finance);
    const stats = (await (await contextStats()).json()).data;
    // Slack, shared mailbox, finance drive.
    expect(stats.sources).toBe(3);
    expect(stats.memories).toBe(2);
  });

  it("the sources list hides other people's private sources from non-managers", async () => {
    actAs(fx.users.finance);
    const rows = (await (await listSources()).json()).data.sources as Array<{ id: string; canRead: boolean }>;
    const ids = rows.map((r) => r.id);
    expect(ids).not.toContain(fx.sources.devGmail.id);
    expect(ids).toContain(fx.sources.adminDriveFinance.id);

    // A source admin sees it to administer it, without read access.
    actAs(fx.users.admin);
    const adminRows = (await (await listSources()).json()).data.sources as Array<{ id: string; canRead: boolean; canManage: boolean; visibility: string }>;
    const gmail = adminRows.find((r) => r.id === fx.sources.devGmail.id);
    expect(gmail).toMatchObject({ canRead: false, canManage: true, visibility: "private" });
  });

  it("only the owner can share a personal mailbox", async () => {
    actAs(fx.users.admin);
    const res = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ permissions: "everyone" }) }), src(fx.sources.devGmail.id));
    expect(res.status).toBe(403);

    actAs(fx.users.viewer);
    const viewer = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ permissions: "everyone" }) }), src(fx.sources.adminSlack.id));
    expect(viewer.status).toBe(403);

    actAs(fx.users.dev);
    const bad = await saveConfig(
      req("/x", { method: "POST", body: JSON.stringify({ permissions: "roles", sharedRoleIds: ["00000000-0000-0000-0000-000000000001"] }) }),
      src(fx.sources.devGmail.id),
    );
    expect(bad.status).toBe(400);
    const ok = await saveConfig(
      req("/x", { method: "POST", body: JSON.stringify({ permissions: "roles", sharedRoleIds: [fx.roles.financeRole.id] }) }),
      src(fx.sources.devGmail.id),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toMatchObject({ visibility: "roles", sharedRoleIds: [fx.roles.financeRole.id] });

    actAs(fx.users.finance);
    const fin = (await (await memory.GET(req("/api/memory?q=mailbox"))).json()).data.memories;
    expect(fin.map((x: { id: string }) => x.id)).toEqual([fromMailbox]);
  });

  it("deleting a source needs the right to manage it", async () => {
    actAs(fx.users.dev);
    expect((await deleteSource(req("/x"), src(fx.sources.adminSlack.id))).status).toBe(403);
    expect((await deleteSource(req("/x"), src(fx.sources.adminLegacyRestricted.id))).status).toBe(404);
    expect((await deleteSource(req("/x"), src(fx.sources.devGmail.id))).status).toBe(200);
    // Memories drawn from its documents go with it instead of turning into "hand written" ones.
    expect(await prisma.orgMemory.findUnique({ where: { id: fromMailbox } })).toBeNull();
  });
});

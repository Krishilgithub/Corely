import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.BOX_CLIENT_ID = "box-client";
process.env.BOX_CLIENT_SECRET = "box-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { BOX_OAUTH } from "./asana-dropbox-box-oauth";
import { boxAccess, boxCollabPrincipals, planBoxEvents, readBoxCursor, runBoxSync, type BoxItem } from "./box";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Box mapping", () => {
  it("collaborations: accepted users (email + id) and groups only", () => {
    expect(
      boxCollabPrincipals([
        { status: "accepted", accessible_by: { type: "user", id: "1", login: "Ann@Acme.com" } },
        { status: "accepted", accessible_by: { type: "group", id: "g" } },
        { status: "pending", accessible_by: { type: "user", id: "2", login: "x@y.com" } },
      ])
    ).toEqual([
      { type: "external_user", provider: "box", id: "1" },
      { type: "email", id: "ann@acme.com" },
      { type: "external_group", provider: "box", id: "g" },
    ]);
  });
  it("links: open anywhere in the chain → public; company → the company domain", () => {
    const owner = [{ type: "email" as const, id: "me@acme.com" }];
    expect(boxAccess({ layers: [{ link: "open", principals: [] }, { link: null, principals: [] }], owner, companyDomain: "acme.com" })).toEqual({ mode: "public" });
    expect(boxAccess({ layers: [{ link: "company", principals: [] }], owner, companyDomain: "acme.com" })).toEqual({
      mode: "restricted",
      principals: [{ type: "email", id: "me@acme.com" }, { type: "domain", id: "acme.com" }],
    });
    expect(boxAccess({ layers: [{ link: "company", principals: [] }], owner, companyDomain: null })).toEqual({ mode: "restricted", principals: owner });
  });
  it("plans events: trash, re-walks, ignores noise", () => {
    const plan = planBoxEvents([
      { event_type: "ITEM_UPLOAD", source: { type: "file", id: "f1" } },
      { event_type: "ITEM_TRASH", source: { type: "file", id: "f2" } },
      { event_type: "ITEM_PREVIEW", source: { type: "file", id: "f3" } },
      { event_type: "ITEM_MOVE", source: { type: "folder", id: "d1" } },
      { event_type: "ITEM_TRASH", source: { type: "folder", id: "d2" } },
      { event_type: "COMMENT_CREATE", source: { type: "folder", id: "d3" } },
    ]);
    expect([...plan.fileIds]).toEqual(["f1"]);
    expect([...plan.trashedFileIds]).toEqual(["f2"]);
    expect([...plan.rewalkFolderIds]).toEqual(["d1"]);
    expect([...plan.trashedFolderIds]).toEqual(["d2"]);
  });
});

function fakeBox() {
  const me = { id: "u-me", login: "me@acme.com" };
  const item = (type: "file" | "folder", id: string, name: string, path: string[], extra: Partial<BoxItem> = {}): BoxItem => ({
    type,
    id,
    name,
    size: 100,
    sha1: `sha-${id}-1`,
    modified_at: "2026-01-01T00:00:00Z",
    item_status: "active",
    owned_by: me,
    has_collaborations: false,
    shared_link: null,
    path_collection: { entries: path.map(p => ({ id: p, name: p === "0" ? "All Files" : p })) },
    parent: { id: path[path.length - 1] },
    ...extra,
  });
  const state = {
    folders: new Map<string, BoxItem[]>(),
    files: new Map<string, BoxItem>(),
    collabs: new Map<string, unknown[]>([["F1", [
      { status: "accepted", accessible_by: { type: "user", id: "u-ann", login: "ann@acme.com" } },
      { status: "accepted", accessible_by: { type: "group", id: "g1" } },
      { status: "pending", accessible_by: { type: "user", id: "u-x", login: "x@else.com" } },
    ]]]),
    events: [] as unknown[][],
    expired: false,
    downloads: [] as string[],
    tokens: { access: "box-a1", refresh: "box-r1" },
    refreshes: 0,
    eventCalls: [] as string[],
  };
  const F1 = item("folder", "F1", "Shared", ["0"], { has_collaborations: true });
  const F2 = item("folder", "F2", "Public", ["0"], { shared_link: { access: "open" } });
  const F3 = item("folder", "F3", "Deep", ["0", "F1"], { shared_link: { access: "company" } });
  const files = [
    item("file", "f0", "root.txt", ["0"]),
    item("file", "f1", "plan.md", ["0", "F1"]),
    item("file", "f3", "deep.txt", ["0", "F1", "F3"]),
    item("file", "f2", "pub.txt", ["0", "F2"]),
    item("file", "f4", "big.pdf", ["0", "F2"], { size: 900 * 1024 * 1024 }),
    item("file", "f5", "legacy.doc", ["0", "F2"], { extension: "doc" }),
  ];
  for (const f of files) state.files.set(f.id, f);
  for (const f of [F1, F2, F3]) state.files.set(f.id, f);
  const rebuild = () => {
    const children = (id: string) => [...state.files.values()].filter(f => f.item_status === "active" && f.parent?.id === id);
    for (const id of ["0", "F1", "F2", "F3"]) state.folders.set(id, children(id));
  };
  rebuild();

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.href === BOX_OAUTH.tokenUrl) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("refresh_token") !== state.tokens.refresh) return json({ error: "invalid_grant" }, 400);
      state.refreshes++;
      state.tokens = { access: `box-a${state.refreshes + 1}`, refresh: `box-r${state.refreshes + 1}` };
      return json({ access_token: state.tokens.access, refresh_token: state.tokens.refresh, expires_in: 3600 });
    }
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${state.tokens.access}`) return json({ status: 401 }, 401);
    if (url.hostname === "dl.boxcloud.com") return new Response("Legacy text from Box", { status: 200 });
    const path = url.pathname.replace("/2.0", "");
    if (path === "/users/me") return json({ ...me, enterprise: { id: "e1", name: "Acme" } });
    if (path === "/events") {
      state.eventCalls.push(url.search);
      if (url.searchParams.get("stream_position") === "now") return json({ next_stream_position: 1000, entries: [], chunk_size: 0 });
      if (state.expired) {
        state.expired = false;
        return json({ type: "error", status: 400, code: "invalid_stream_position" }, 400);
      }
      const entries = state.events.shift() ?? [];
      return json({ entries, chunk_size: entries.length, next_stream_position: Number(url.searchParams.get("stream_position")) + 1 });
    }
    let m = path.match(/^\/folders\/(\w+)\/items$/);
    if (m) {
      const list = state.folders.get(m[1]);
      return list ? json({ entries: list, next_marker: null }) : json({ status: 404 }, 404);
    }
    m = path.match(/^\/folders\/(\w+)\/collaborations$/);
    if (m) return json({ entries: state.collabs.get(m[1]) ?? [] });
    m = path.match(/^\/folders\/(\w+)$/);
    if (m) {
      const f = state.files.get(m[1]);
      return f && f.item_status === "active" ? json(f) : json({ status: 404 }, 404);
    }
    m = path.match(/^\/files\/(\w+)\/content$/);
    if (m) {
      state.downloads.push(m[1]);
      return new Response(`Text of ${state.files.get(m[1])?.name} ${state.files.get(m[1])?.sha1}`, { status: 200 });
    }
    m = path.match(/^\/files\/(\w+)$/);
    if (m) {
      const f = state.files.get(m[1]);
      if (!f) return json({ status: 404 }, 404);
      if (url.searchParams.get("fields") === "representations") {
        return json({ representations: { entries: [{ representation: "extracted_text", status: { state: "success" }, content: { url_template: "https://dl.boxcloud.com/api/2.0/internal_files/f5/versions/1/representations/extracted_text/content/{+asset_path}" } }] } });
      }
      return json(f);
    }
    return json({ status: 400, message: `unexpected ${path}` }, 400);
  };
  return { fetch: fetchImpl as typeof fetch, state, rebuild, item };
}

describeDb("Box connector (Postgres, Box API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let api: ReturnType<typeof fakeBox>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("box");
    api = fakeBox();
    // Expired: the first call must refresh (and rotate the refresh token).
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("box-a1"), refreshToken: encrypt("box-r1"), tokenExpiry: new Date(Date.now() - 60_000) },
    });
  });
  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { userId: fx.user.id } });
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });

  async function run(trigger: "connect" | "schedule" | "webhook", hint?: unknown) {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runBoxSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: api.fetch, sleep: async () => {}, continueLater: async () => {}, ensureWebhooks: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const principals = (d: { access: Array<{ principalType: string; provider: string; principalId: string }> }) =>
    d.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort();
  const cursor = async () => readBoxCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);

  it("rotates the refresh token, walks the tree after taking a stream position, and maps collaborations", async () => {
    const result = await run("connect");
    expect(api.state.refreshes).toBe(1);
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(source.refreshToken!)).toBe("box-r2");
    expect(result).toMatchObject({ error: expect.stringContaining("larger than the 25 MB limit") });
    expect(api.state.eventCalls[0]).toContain("stream_position=now");

    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual(["box-file-f0", "box-file-f1", "box-file-f2", "box-file-f3", "box-file-f5"]);
    const by = new Map(all.map(d => [d.externalId, d]));
    expect(principals(by.get("box-file-f0")!)).toEqual(["email::me@acme.com", "external_user:box:u-me"]);
    expect(principals(by.get("box-file-f1")!)).toEqual(["email::ann@acme.com", "email::me@acme.com", "external_group:box:g1", "external_user:box:u-ann", "external_user:box:u-me"]);
    // Inherits F1's collaborators, plus the company link on F3.
    expect(principals(by.get("box-file-f3")!)).toEqual(["domain::acme.com", "email::ann@acme.com", "email::me@acme.com", "external_group:box:g1", "external_user:box:u-ann", "external_user:box:u-me"]);
    expect(by.get("box-file-f2")!.aclMode).toBe("public");
    expect(by.get("box-file-f5")!.rawContent).toBe("Legacy text from Box");
    expect(by.get("box-file-f1")!.url).toBe("https://app.box.com/file/f1");
    const c = await cursor();
    expect(c.streamPosition).toBe("1000");
    expect(c.walk).toBeUndefined();
  });

  it("incremental runs read the events stream: trashed files and folders go, uploads re-index, unchanged files are not downloaded", async () => {
    api.state.downloads.length = 0;
    const f1 = api.state.files.get("f1")!;
    api.state.files.set("f1", { ...f1, sha1: "sha-f1-2" });
    api.state.files.set("f2", { ...api.state.files.get("f2")!, item_status: "trashed" });
    api.state.files.set("F3", { ...api.state.files.get("F3")!, item_status: "trashed" });
    api.rebuild();
    api.state.events = [[
      { event_type: "ITEM_UPLOAD", source: { type: "file", id: "f1" } },
      { event_type: "ITEM_TRASH", source: { type: "file", id: "f2" } },
      { event_type: "ITEM_TRASH", source: { type: "folder", id: "F3" } },
      { event_type: "ITEM_RENAME", source: { type: "folder", id: "F1" } },
    ]];
    await run("schedule");
    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual(["box-file-f0", "box-file-f1", "box-file-f5"]);
    expect(all.find(d => d.externalId === "box-file-f1")!.rawContent).toContain("sha-f1-2");
    expect(api.state.downloads).toEqual(["f1"]); // the F1 re-walk found f1 unchanged after its refresh
    expect((await cursor()).streamPosition).toBe("1001");
  });

  it("an expired stream position starts a full walk that removes what is gone", async () => {
    api.state.files.set("f0", { ...api.state.files.get("f0")!, item_status: "trashed" });
    api.rebuild();
    api.state.expired = true;
    await run("schedule");
    expect((await docs()).map(d => d.externalId)).toEqual(["box-file-f1", "box-file-f5"]);
    expect((await cursor()).fullAt).toBeDefined();
  });

  it("webhook hints refresh files and re-walk folders first", async () => {
    api.state.files.set("f7", api.item("file", "f7", "new.txt", ["0", "F1"]));
    api.rebuild();
    await run("webhook", { provider: "box", folderIds: ["F1"], fileIds: ["missing"] });
    expect((await docs()).map(d => d.externalId)).toContain("box-file-f7");
  });
});

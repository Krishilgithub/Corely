import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.DROPBOX_APP_KEY = "dbx-key";
process.env.DROPBOX_APP_SECRET = "dbx-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import {
  LinkIndex,
  dropboxAccess,
  dropboxApiArg,
  dropboxMemberPrincipals,
  readDropboxCursor,
  runDropboxSync,
  teamRootOf,
  type DropboxEntry,
} from "./dropbox";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Dropbox mapping", () => {
  it("escapes Dropbox-API-Arg to ASCII and finds the team root", () => {
    expect(dropboxApiArg({ path: "/Café ✓" })).toBe('{"path":"/Caf\\u00e9 \\u2713"}');
    expect(teamRootOf({ account_id: "a", root_info: { ".tag": "team", root_namespace_id: "1", home_namespace_id: "2" } })).toBe("1");
    expect(teamRootOf({ account_id: "a", root_info: { ".tag": "user", root_namespace_id: "2", home_namespace_id: "2" } })).toBeNull();
  });

  it("maps links and members to access", () => {
    const links = new LinkIndex();
    links.add({ id: "id:pub", path_lower: "/p/a.txt", link_permissions: { resolved_visibility: { ".tag": "public" } } });
    links.add({ path_lower: "/team", link_permissions: { effective_audience: { ".tag": "team" } } });
    links.add({ path_lower: "/pw", link_permissions: { resolved_visibility: { ".tag": "password" } } });
    expect(links.audienceFor("id:pub", "/p/a.txt")).toBe("public");
    expect(links.audienceFor("id:x", "/team/deep/b.txt")).toBe("team");
    expect(links.audienceFor("id:x", "/teamwork/b.txt")).toBeNull();
    expect(links.audienceFor("id:x", "/pw/b.txt")).toBeNull();

    const owner = [{ type: "email" as const, id: "me@acme.test" }];
    const members = dropboxMemberPrincipals({
      users: [{ user: { account_id: "dbid:ann", email: "Ann@Acme.test" } }],
      invitees: [{ invitee: { ".tag": "email", email: "inv@other.test" } }],
      groups: [{ group: { group_id: "g:1", group_type: { ".tag": "user_managed" } } }],
    });
    expect(dropboxAccess({ link: null, members, owner })).toEqual({
      mode: "restricted",
      principals: [
        { type: "email", id: "me@acme.test" },
        { type: "email", id: "ann@acme.test" },
        { type: "external_user", provider: "dropbox", id: "dbid:ann" },
        { type: "email", id: "inv@other.test" },
        { type: "external_group", provider: "dropbox", id: "g:1" },
      ],
    });
    expect(dropboxAccess({ link: null, members: dropboxMemberPrincipals({ groups: [{ group: { group_id: "g:all", group_type: { ".tag": "team" } } }] }), owner })).toEqual({ mode: "source" });
    expect(dropboxAccess({ link: "public", members, owner })).toEqual({ mode: "public" });
    expect(dropboxAccess({ link: "team", members: null, owner })).toEqual({ mode: "source" });
    expect(dropboxAccess({ link: null, members: null, owner })).toEqual({ mode: "restricted", principals: owner });
  });
});

const file = (id: string, path: string, extra: Partial<DropboxEntry> = {}): DropboxEntry => ({
  ".tag": "file",
  id,
  name: path.split("/").pop()!,
  path_lower: path.toLowerCase(),
  path_display: path,
  rev: "r1",
  size: 100,
  server_modified: "2026-01-01T00:00:00Z",
  is_downloadable: true,
  ...extra,
});

function fakeDropbox() {
  const state = {
    pages: [] as DropboxEntry[][],
    changes: [] as DropboxEntry[][],
    reset: false,
    downloads: [] as string[],
    content: new Map<string, string>(),
    pathRoots: new Set<string>(),
  };
  const listFolder = (startPage: number) => {
    const entries = state.pages[startPage] ?? [];
    const more = startPage + 1 < state.pages.length;
    return json({ entries, cursor: more ? `list-${startPage + 1}` : "final-cursor", has_more: more });
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== "Bearer dbx-token") return json({ error_summary: "invalid_access_token/" }, 401);
    const root = headers.get("dropbox-api-path-root");
    if (root) state.pathRoots.add(root);
    const route = url.replace(/^https:\/\/(api|content)\.dropboxapi\.com\/2\//, "");
    const arg = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
    switch (route) {
      case "users/get_current_account":
        return json({ account_id: "dbid:me", email: "Me@Acme.test", root_info: { ".tag": "team", root_namespace_id: "100", home_namespace_id: "200" }, team: { name: "Acme" } });
      case "sharing/list_shared_links":
        return json({
          links: [
            { ".tag": "file", id: "id:c", path_lower: "/public/readme.txt", link_permissions: { resolved_visibility: { ".tag": "public" } } },
            { ".tag": "folder", path_lower: "/linked", link_permissions: { effective_audience: { ".tag": "team" } } },
          ],
          has_more: false,
        });
      case "sharing/list_folder_members":
        if (arg.shared_folder_id === "sf1") {
          return json({ users: [{ user: { account_id: "dbid:ann", email: "ann@acme.test" } }], groups: [{ group: { group_id: "g:eng", group_type: { ".tag": "user_managed" } } }], invitees: [{ invitee: { ".tag": "email", email: "inv@other.test" } }] });
        }
        if (arg.shared_folder_id === "sf2") return json({ users: [], groups: [{ group: { group_id: "g:all", group_type: { ".tag": "team" } } }], invitees: [] });
        return json({ error_summary: "access_error/", error: { ".tag": "access_error" } }, 409);
      case "sharing/list_file_members":
        return json({ users: [{ user: { account_id: "dbid:zed", email: "zed@acme.test" } }], groups: [], invitees: [] });
      case "files/list_folder":
        return listFolder(0);
      case "files/list_folder/continue": {
        if (String(arg.cursor).startsWith("list-")) return listFolder(Number(String(arg.cursor).slice(5)));
        if (state.reset) {
          state.reset = false;
          return json({ error_summary: "reset/..", error: { ".tag": "reset" } }, 409);
        }
        const entries = state.changes.shift() ?? [];
        return json({ entries, cursor: `delta-${state.changes.length}`, has_more: state.changes.length > 0 });
      }
      case "files/get_metadata":
        return json({ error_summary: "path/not_found/", error: { ".tag": "path" } }, 409);
      case "files/download": {
        const path = JSON.parse(headers.get("dropbox-api-arg")!).path as string;
        state.downloads.push(path);
        return new Response(state.content.get(path) ?? `Text of ${path}`, { status: 200 });
      }
    }
    return json({ error_summary: `unexpected ${route}` }, 400);
  };
  return { fetch: fetchImpl as typeof fetch, state };
}

describeDb("Dropbox connector (Postgres, Dropbox API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let api: ReturnType<typeof fakeDropbox>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("dropbox");
    api = fakeDropbox();
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("dbx-token"), refreshToken: encrypt("dbx-refresh"), tokenExpiry: new Date(Date.now() + 3600_000) },
    });
    api.state.pages = [
      [
        { ".tag": "folder", id: "id:fold", name: "shared", path_lower: "/shared", path_display: "/Shared", sharing_info: { shared_folder_id: "sf1" } },
        file("id:a", "/Shared/plan.txt", { sharing_info: { parent_shared_folder_id: "sf1" } }),
        file("id:b", "/Private/notes.md"),
        file("id:c", "/Public/readme.txt"),
      ],
      [
        file("id:d", "/Teamwide/x.txt", { sharing_info: { parent_shared_folder_id: "sf2" } }),
        file("id:e", "/big.pdf", { size: 500 * 1024 * 1024 }),
        file("id:f", "/image.png"),
        file("id:g", "/solo.txt", { has_explicit_shared_members: true }),
        file("id:h", "/Linked/y.txt"),
      ],
    ];
  });
  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { userId: fx.user.id } });
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });

  async function run(trigger: "connect" | "schedule" | "webhook") {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runDropboxSync(fx.source.id, { runId: r.id, trigger }, { fetch: api.fetch, sleep: async () => {}, continueLater: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const principals = (d: { access: Array<{ principalType: string; provider: string; principalId: string }> }) =>
    d.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort();
  const cursor = async () => readDropboxCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);

  it("lists the team space page by page, skips large/unsupported files and maps sharing", async () => {
    const result = await run("connect");
    expect(result).toMatchObject({ error: expect.stringContaining("skipped 1 larger than the 25 MB limit") });
    expect(api.state.pathRoots).toEqual(new Set([JSON.stringify({ ".tag": "root", root: "100" })]));
    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual(["dropbox-id:a", "dropbox-id:b", "dropbox-id:c", "dropbox-id:d", "dropbox-id:g", "dropbox-id:h"]);
    const by = new Map(all.map(d => [d.externalId, d]));
    expect(principals(by.get("dropbox-id:a")!)).toEqual([
      "email::ann@acme.test", "email::inv@other.test", "email::me@acme.test", "external_group:dropbox:g:eng", "external_user:dropbox:dbid:ann", "external_user:dropbox:dbid:me",
    ]);
    expect(by.get("dropbox-id:b")!.aclMode).toBe("restricted");
    expect(principals(by.get("dropbox-id:b")!)).toEqual(["email::me@acme.test", "external_user:dropbox:dbid:me"]);
    expect(by.get("dropbox-id:c")!.aclMode).toBe("public");
    expect(by.get("dropbox-id:d")!.aclMode).toBe("source"); // whole-team group
    expect(principals(by.get("dropbox-id:g")!)).toContain("email::zed@acme.test");
    expect(by.get("dropbox-id:h")!.aclMode).toBe("source"); // team link on the folder
    expect(by.get("dropbox-id:a")!.rawContent).toBe("Text of id:a");
    expect(by.get("dropbox-id:a")!.url).toBe("https://www.dropbox.com/preview/Shared/plan.txt");
    const c = await cursor();
    expect(c.cursor).toBe("final-cursor");
    expect(c.listing).toBeUndefined();
    expect(c.root).toBe("100");
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.config).toMatchObject({ dropboxAccountId: "dbid:me", dropboxTeamRoot: "100" });
  });

  it("incremental runs apply deletions (folders too), edits and moves without re-downloading unchanged files", async () => {
    api.state.downloads.length = 0;
    api.state.content.set("id:b", "Edited notes");
    api.state.changes = [[
      { ".tag": "deleted", name: "shared", path_lower: "/shared" },
      file("id:b", "/Private/notes.md", { rev: "r2" }),
      { ".tag": "deleted", name: "solo.txt", path_lower: "/solo.txt" },
      file("id:g", "/Moved/solo.txt", { has_explicit_shared_members: true }),
    ]];
    await run("webhook");
    const all = await docs();
    const ids = all.map(d => d.externalId);
    expect(ids).not.toContain("dropbox-id:a");
    expect(ids).toContain("dropbox-id:g");
    expect(all.find(d => d.externalId === "dropbox-id:b")!.rawContent).toBe("Edited notes");
    expect(api.state.downloads).toEqual(["id:b"]); // the moved file kept its rev
    expect((all.find(d => d.externalId === "dropbox-id:g")!.metadata as { pathLower?: string }).pathLower).toBe("/moved/solo.txt");
  });

  it("a reset cursor starts a full listing that removes what is gone", async () => {
    api.state.reset = true;
    api.state.pages = [[file("id:c", "/Public/readme.txt"), file("id:g", "/Moved/solo.txt", { has_explicit_shared_members: true })]];
    await run("schedule");
    expect((await docs()).map(d => d.externalId)).toEqual(["dropbox-id:c", "dropbox-id:g"]);
    expect((await cursor()).cursor).toBe("final-cursor");
  });

  it("a full listing that runs out of time resumes from its saved cursor", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: { version: 1 } } });
    api.state.pages = [[file("id:c", "/Public/readme.txt", { rev: "r9" })], [file("id:g", "/Moved/solo.txt")]];
    const continueLater = vi.fn(async () => {});
    // The clock jumps an hour while the first page is processed: the run must stop before page two.
    let offset = 0;
    const timed = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await api.fetch(input, init);
      if (String(input).endsWith("files/download")) offset = 3600_000;
      return res;
    }) as typeof fetch;
    const r = await startSyncRun({ sourceId: fx.source.id, trigger: "schedule" });
    const result = await runDropboxSync(fx.source.id, { runId: r.id, trigger: "schedule" }, { fetch: timed, sleep: async () => {}, continueLater, budgetMs: 60_000, now: () => Date.now() + offset });
    await finishSyncRun(r.id, { status: "partial" });
    expect(result).toMatchObject({ status: "partial" });
    expect(continueLater).toHaveBeenCalled();
    expect((await cursor()).listing?.cursor).toBe("list-1");
    await run("schedule");
    const c = await cursor();
    expect(c.listing).toBeUndefined();
    expect((await docs()).map(d => d.externalId)).toEqual(["dropbox-id:c", "dropbox-id:g"]);
  });
});

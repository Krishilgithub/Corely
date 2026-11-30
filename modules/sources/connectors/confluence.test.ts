import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ATLASSIAN_CLIENT_ID = "atl-client";
process.env.ATLASSIAN_CLIENT_SECRET = "atl-secret";
process.env.ATLASSIAN_ACL_MAX_USERS = "3";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { runConfluenceSync, readConfluenceCursor, cql } from "./confluence";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Item {
  id: string;
  type: "page" | "blogpost" | "comment" | "attachment";
  title: string;
  space: { id: number; key: string; name: string };
  when: string;
  version: number;
  body?: string;
  ancestors?: Array<{ id: string; title: string }>;
  container?: { id: string; type: string };
  mediaType?: string;
}

function fakeConfluence(cloudId: string) {
  const base = `https://api.atlassian.com/ex/confluence/${cloudId}`;
  const OPEN = { id: 1, key: "OPEN", name: "Open" };
  const PRIV = { id: 2, key: "PRIV", name: "Private" };
  const LOCK = { id: 3, key: "LOCK", name: "Locked" };
  const state = {
    items: [
      { id: "10", type: "page", title: "Runbook", space: OPEN, when: "2026-02-01T10:00:00.000Z", version: 1, body: "<h2>Intro</h2><p>Hello &amp; welcome</p>" },
      { id: "11", type: "page", title: "Restricted parent", space: OPEN, when: "2026-02-01T11:00:00.000Z", version: 1, body: "<p>parent</p>" },
      { id: "12", type: "page", title: "Child", space: OPEN, when: "2026-02-01T12:00:00.000Z", version: 3, body: "<p>child</p>", ancestors: [{ id: "11", title: "Restricted parent" }] },
      { id: "20", type: "blogpost", title: "Launch post", space: PRIV, when: "2026-02-02T10:00:00.000Z", version: 1, body: "<p>We launched</p>" },
      { id: "30", type: "page", title: "Locked page", space: LOCK, when: "2026-02-03T10:00:00.000Z", version: 1, body: "<p>secret</p>" },
      { id: "att40", type: "attachment", title: "notes.txt", space: OPEN, when: "2026-02-04T10:00:00.000Z", version: 1, container: { id: "10", type: "page" }, mediaType: "text/plain" },
      { id: "att41", type: "attachment", title: "diagram.png", space: OPEN, when: "2026-02-04T11:00:00.000Z", version: 1, container: { id: "10", type: "page" }, mediaType: "image/png" },
    ] as Item[],
    restrictions: {
      "11": { user: [{ accountId: "u1", accountType: "atlassian" }], group: [{ id: "g-page", name: "page-group" }] },
      "12": { user: [{ accountId: "u1", accountType: "atlassian" }, { accountId: "u5", accountType: "atlassian" }], group: [] },
    } as Record<string, { user: Array<{ accountId: string; accountType?: string; email?: string }>; group: Array<{ id: string; name: string }> }>,
    comments: { "10": [{ id: "c1", status: "current", version: { createdAt: "2026-02-01T10:30:00.000Z", authorId: "u9" }, body: { storage: { value: "<p>Looks good</p>" } } }] } as Record<string, unknown[]>,
    cqls: [] as string[],
    downloads: 0,
  };

  const content = (i: Item, restrictionsExpanded = true) => ({
    id: i.id,
    type: i.type,
    status: "current",
    title: i.title,
    space: i.space,
    version: { number: i.version, when: i.when, by: { displayName: "Author" } },
    body: i.body ? { storage: { value: i.body } } : undefined,
    ancestors: i.ancestors ?? [],
    container: i.container,
    extensions: i.mediaType ? { mediaType: i.mediaType, fileSize: 20 } : undefined,
    restrictions: restrictionsExpanded
      ? { read: { restrictions: { user: { results: state.restrictions[i.id]?.user ?? [], size: state.restrictions[i.id]?.user.length ?? 0 }, group: { results: state.restrictions[i.id]?.group ?? [], size: state.restrictions[i.id]?.group.length ?? 0 } } } }
      : undefined,
    _links: { webui: `/spaces/${i.space.key}/pages/${i.id}` },
  });

  const page = (results: unknown[], cursor: number, more: boolean, cqlText: string) =>
    json({ results, _links: { base: "https://acme.atlassian.net/wiki", ...(more ? { next: `/rest/api/content/search?cql=${encodeURIComponent(cqlText)}&cursor=${cursor}&limit=2` } : {}) } });

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer conf-token");
    const path = url.href.slice(base.length).split("?")[0];
    const q = url.searchParams;
    if (path === "/wiki/rest/api/user/current") return json({ accountId: "conf-owner", email: "Owner@Acme.test", timeZone: "UTC" });
    if (path === "/wiki/rest/api/user") return json({ accountId: q.get("accountId"), displayName: q.get("accountId") === "u9" ? "Commenter" : "Someone" });
    if (path === "/wiki/api/v2/spaces") {
      return q.get("cursor")
        ? json({ results: [{ id: "3", key: "LOCK", name: "Locked" }] })
        : json({ results: [{ id: "1", key: "OPEN", name: "Open", description: { plain: { value: "Team wiki" } } }, { id: "2", key: "PRIV", name: "Private" }], _links: { next: "/wiki/api/v2/spaces?cursor=s2" } });
    }
    const perms = /^\/wiki\/api\/v2\/spaces\/(\d+)\/permissions$/.exec(path);
    if (perms) {
      const read = (type: string, id: string) => ({ principal: { type, id }, operation: { key: "read", targetType: "space" } });
      if (perms[1] === "1") return json({ results: [read("group", "g-all"), { principal: { type: "user", id: "admin" }, operation: { key: "administer", targetType: "space" } }] });
      if (perms[1] === "2") return json({ results: [read("user", "u1"), read("user", "u2"), read("group", "g-small"), read("role", "r1")] });
      return json({ message: "Forbidden" }, 403);
    }
    const group = /^\/wiki\/rest\/api\/group\/([^/]+)\/membersByGroupId$/.exec(path);
    if (group) {
      if (group[1] === "g-all") return json({ totalSize: 10, results: [] });
      if (group[1] === "g-small") return json({ totalSize: 1, results: [{ accountId: "u3", email: "U3@acme.test", accountType: "atlassian" }] });
      return json({ totalSize: 1, results: [{ accountId: "u2", accountType: "atlassian" }] });
    }
    const restr = /^\/wiki\/rest\/api\/content\/([^/]+)\/restriction\/byOperation\/read$/.exec(path);
    if (restr) {
      const r = state.restrictions[restr[1]];
      return json({ operation: "read", restrictions: { user: { results: r?.user ?? [], size: r?.user.length ?? 0 }, group: { results: r?.group ?? [], size: r?.group.length ?? 0 } } });
    }
    const comments = /^\/wiki\/api\/v2\/(pages|blogposts)\/(\d+)\/footer-comments$/.exec(path);
    if (comments) return json({ results: state.comments[comments[2]] ?? [] });
    const atts = /^\/wiki\/api\/v2\/(pages|blogposts)\/(\d+)\/attachments$/.exec(path);
    if (atts) {
      return json({
        results: state.items
          .filter(i => i.type === "attachment" && i.container?.id === atts[2])
          .map(i => ({ id: i.id, title: i.title, status: "current", mediaType: i.mediaType, fileSize: 20, version: { number: i.version, createdAt: i.when }, webuiLink: `/att/${i.id}` })),
      });
    }
    const dl = /^\/wiki\/rest\/api\/content\/(\d+)\/child\/attachment\/([^/]+)\/download$/.exec(path);
    if (dl) {
      state.downloads++;
      return new Response(`attachment text of ${dl[2]}`, { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (path === "/wiki/rest/api/content/search") {
      const text = q.get("cql") ?? "";
      state.cqls.push(text);
      const cursor = Number(q.get("cursor") ?? 0);
      const ids = /id IN \(([^)]*)\)/.exec(text)?.[1]?.split(", ") ?? (/^id = (\S+)/.exec(text) ? [/^id = (\S+)/.exec(text)![1]] : null);
      if (ids) return page(state.items.filter(i => ids.includes(i.id)).map(i => content(i)), 0, false, text);
      const inSpace = /^space = "([^"]+)" AND /.exec(text)?.[1];
      if (inSpace && text.includes("type IN (page, blogpost) ORDER BY"))
        return page(state.items.filter(i => i.space.key === inSpace && (i.type === "page" || i.type === "blogpost")).map(i => content(i)), 0, false, text);
      if (inSpace && text.includes("type = attachment")) return page(state.items.filter(i => i.space.key === inSpace && i.type === "attachment").map(i => content(i, false)), 0, false, text);
      const since = /lastmodified >= "([^"]+)"/.exec(text)?.[1];
      const sinceMs = since ? Date.parse(since.replace(/\//g, "-").replace(" ", "T") + ":00Z") : 0;
      const items = state.items.filter(i => Date.parse(i.when) >= sinceMs).sort((a, b) => a.when.localeCompare(b.when));
      const slice = items.slice(cursor, cursor + 2).map(i => content(i));
      return page(slice, cursor + 2, items.length > cursor + 2, text);
    }
    return json({ message: `unexpected ${path}` }, 500);
  };
  return { fetch: fetchImpl as typeof fetch, state };
}

describeDb("Confluence connector (Postgres, Confluence API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const cloudId = randomUUID();
  let conf: ReturnType<typeof fakeConfluence>;
  const continueLater = vi.fn(async () => {});

  beforeAll(async () => {
    fx = await createWorkspaceFixture("confluence");
    conf = fakeConfluence(cloudId);
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("conf-token"), refreshToken: encrypt("r"), tokenExpiry: new Date(Date.now() + 3600_000), config: { cloudId, siteUrl: "https://acme.atlassian.net" } },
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

  async function run(trigger: "connect" | "schedule" | "manual" | "webhook", hint?: unknown) {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runConfluenceSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: conf.fetch, sleep: async () => {}, continueLater });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const byId = async (id: string) => (await docs()).find(d => d.externalId === id);
  const principals = (d: { access: Array<{ principalType: string; principalId: string }> } | undefined) => (d?.access ?? []).map(a => `${a.principalType}:${a.principalId}`).sort();

  it("backfills spaces, pages, blog posts, comments and parsable attachments", async () => {
    const result = await run("connect");
    // The LOCK space's permissions are unreadable: indexed owner-only and reported.
    expect(result).toMatchObject({ status: "partial", error: expect.stringContaining("space LOCK") });
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).toEqual([
      "confluence-attachment-att40",
      "confluence-blogpost-20",
      "confluence-page-10",
      "confluence-page-11",
      "confluence-page-12",
      "confluence-page-30",
      "confluence-space-1",
      "confluence-space-2",
      "confluence-space-3",
    ]);
    const runbook = (await byId("confluence-page-10"))!;
    expect(runbook.url).toBe("https://acme.atlassian.net/wiki/spaces/OPEN/pages/10");
    expect(runbook.sourceUpdatedAt?.toISOString()).toBe("2026-02-01T10:00:00.000Z");
    expect(runbook.rawContent).toContain("## Intro\n\nHello & welcome");
    expect(runbook.rawContent).toContain("Space: Open (OPEN)");
    expect(runbook.rawContent).toContain("Commenter: Looks good");
    expect((await byId("confluence-page-12"))!.rawContent).toContain("Path: Restricted parent");
    expect((await byId("confluence-attachment-att40"))!.rawContent).toContain("attachment text of att40");
    expect((await byId("confluence-space-1"))!.rawContent).toContain("Team wiki");
    expect(conf.state.downloads).toBe(1); // the PNG is never downloaded
    expect(readConfluenceCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).since).toBe("2026-02-04T11:00:00.000Z");
    expect(await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "atlassian", externalId: "conf-owner" } } })).toMatchObject({ userId: fx.user.id });
  });

  it("mirrors space permissions and page restrictions (with ancestors)", async () => {
    // OPEN is readable by a group bigger than the cap → company-wide.
    expect((await byId("confluence-page-10"))!.aclMode).toBe("source");
    expect((await byId("confluence-attachment-att40"))!.aclMode).toBe("source");
    expect((await byId("confluence-space-1"))!.aclMode).toBe("source");
    // A restricted page in an open space: its users + expanded group (+ the group itself) + owner.
    expect(principals(await byId("confluence-page-11"))).toEqual(["external_group:g-page", "external_user:conf-owner", "external_user:u1", "external_user:u2"]);
    // Child of a restricted page: intersection of both restrictions (u5 is not allowed on the parent).
    expect(principals(await byId("confluence-page-12"))).toEqual(["external_user:conf-owner", "external_user:u1"]);
    // PRIV space: listed users, expanded small group with its email; unknown principal kinds ignored.
    expect(principals(await byId("confluence-blogpost-20"))).toEqual(["email:u3@acme.test", "external_group:g-small", "external_user:conf-owner", "external_user:u1", "external_user:u2", "external_user:u3"]);
    // LOCK: unreadable permissions → only the owner.
    expect(principals(await byId("confluence-page-30"))).toEqual(["external_user:conf-owner"]);
  });

  it("skips unchanged content, and a changed comment re-indexes its page", async () => {
    conf.state.cqls.length = 0;
    await run("schedule");
    expect(embed).not.toHaveBeenCalled();
    expect(conf.state.cqls).not.toContain("id = 10"); // no container lookups for unchanged attachments
    expect(conf.state.cqls).toContain(cql({ types: ["page", "blogpost", "comment", "attachment"], since: "2026-02-04T11:00:00.000Z", timeZone: "UTC" }));

    conf.state.comments["10"].push({ id: "c2", status: "current", version: { createdAt: "2026-03-01T00:00:00.000Z", authorId: "u7" }, body: { storage: { value: "<p>Ship it</p>" } } });
    conf.state.items.push({ id: "c2", type: "comment", title: "Re: Runbook", space: { id: 1, key: "OPEN", name: "Open" }, when: "2026-03-01T00:00:00.000Z", version: 1, container: { id: "10", type: "page" } });
    await run("schedule");
    expect(embed).toHaveBeenCalledTimes(1);
    expect((await byId("confluence-page-10"))!.rawContent).toContain("Someone: Ship it");
  });

  it("re-checks access daily even when versions did not change", async () => {
    conf.state.restrictions["12"] = { user: [{ accountId: "u2", accountType: "atlassian" }], group: [] };
    await run("manual");
    expect(embed).not.toHaveBeenCalled();
    expect(principals(await byId("confluence-page-12"))).toEqual(["external_user:conf-owner", "external_user:u2"]);
  });

  it("removes deleted pages on reconcile and on webhook hints (with their attachments)", async () => {
    conf.state.items = conf.state.items.filter(i => i.id !== "11");
    await run("manual");
    expect(await byId("confluence-page-11")).toBeUndefined();

    conf.state.items = conf.state.items.filter(i => i.id !== "10" && i.container?.id !== "10");
    await run("webhook", { provider: "confluence", contentIds: ["10"] });
    expect(await byId("confluence-page-10")).toBeUndefined();
    expect(await byId("confluence-attachment-att40")).toBeUndefined();
    expect(await byId("confluence-page-12")).toBeDefined();
  });

  it("hinted pages are refreshed with their attachments", async () => {
    conf.state.items.push({ id: "att42", type: "attachment", title: "spec.md", space: { id: 1, key: "OPEN", name: "Open" }, when: "2020-01-01T00:00:00.000Z", version: 1, container: { id: "12", type: "page" }, mediaType: "text/markdown" });
    await run("webhook", { provider: "confluence", contentIds: ["12"] });
    const att = await byId("confluence-attachment-att42");
    expect(att?.rawContent).toContain("attachment text of att42");
    expect(principals(att)).toEqual(["external_user:conf-owner", "external_user:u2"]);
  });
});

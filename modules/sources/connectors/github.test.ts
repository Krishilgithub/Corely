import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { runGitHubSync, readGitHubCursor } from "./github";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));

/** A tiny GitHub API: enough routes for one public and one private repository. */
function fakeGitHub(login: string) {
  const state = {
    issues: [
      { id: 11, number: 1, title: "Crash on start", body: "Steps…", state: "open", comments: 2, updated_at: "2026-01-01T10:00:00Z", created_at: "2026-01-01T09:00:00Z", user: { login: "alice" }, html_url: "https://github.com/acme/core/issues/1" },
      { id: 12, number: 2, title: "Fix crash", body: "Fixes #1", state: "closed", comments: 0, updated_at: "2026-01-02T10:00:00Z", created_at: "2026-01-02T09:00:00Z", user: { login: "bob" }, html_url: "https://github.com/acme/core/pull/2", pull_request: {} },
      { id: 13, number: 3, title: "Docs typo", body: "Typo", state: "open", comments: 0, updated_at: "2026-01-03T10:00:00Z", created_at: "2026-01-03T09:00:00Z", user: { login: "bob" }, html_url: "https://github.com/acme/core/issues/3" },
    ],
    tree: [
      { path: "README.md", type: "blob", sha: "sha-readme", size: 20 },
      { path: "docs/guide.md", type: "blob", sha: "sha-guide", size: 20 },
      { path: "src/index.ts", type: "blob", sha: "sha-code", size: 20 },
    ],
    treeSha: "tree-1",
    releases: [{ id: 71, tag_name: "v1.0.0", name: "One", body: "First release", draft: false, html_url: "https://github.com/acme/core/releases/v1", published_at: "2026-01-04T00:00:00Z", author: { login: "alice" } }],
    rateLimitOnce: true,
  };
  const requests: string[] = [];
  const repoBase = (id: number, name: string, priv: boolean) => ({
    id, name, full_name: `acme/${name}`, private: priv, visibility: priv ? "private" : "public", owner: { login: "acme" },
    default_branch: "main", html_url: `https://github.com/acme/${name}`, has_issues: true, has_discussions: priv,
  });
  const core = repoBase(202, "core", true);
  const site = repoBase(101, "site", false);
  const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
    new Response(JSON.stringify(body), { status: init.status ?? 200, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  const b64 = (s: string) => Buffer.from(s).toString("base64");

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname;
    const q = url.searchParams;
    requests.push(`${init?.method ?? "GET"} ${path}?${q.toString()}`);

    if (path === "/user") return json({ login, id: 1 }, { headers: { "x-oauth-scopes": "repo, read:org" } });
    if (path === "/user/repos") {
      if (state.rateLimitOnce) {
        state.rateLimitOnce = false;
        return json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 2) } });
      }
      return q.get("page") === "2"
        ? json([core])
        : json([site], { headers: { link: '<https://api.github.com/user/repos?page=2>; rel="next"' } });
    }
    if (path === "/repos/acme/core") return json(core);
    if (path === "/repos/acme/site") return json(site);
    if (path === "/repos/acme/core/collaborators") {
      return q.get("page") === "2"
        ? json([{ login: "bob" }])
        : json([{ login: "Alice" }], { headers: { link: '<https://api.github.com/repos/acme/core/collaborators?page=2>; rel="next"' } });
    }
    if (path === "/users/Alice") return json({ login: "Alice", email: "alice@acme.test" });
    if (path === "/users/bob") return json({ login: "bob", email: null });
    if (path === "/repos/acme/core/issues") {
      const since = q.get("since");
      let items = state.issues.filter(i => !since || i.updated_at >= since);
      if (q.get("sort") === "updated") items = [...items].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
      // Two items per page to exercise pagination.
      const page = Number(q.get("page") ?? "1");
      const slice = items.slice((page - 1) * 2, page * 2);
      const next = items.length > page * 2 ? { link: `<https://api.github.com/repos/acme/core/issues?${new URLSearchParams({ ...Object.fromEntries(q), page: String(page + 1) })}>; rel="next"` } : undefined;
      return json(slice, { headers: next });
    }
    if (path === "/repos/acme/site/issues") return json([]);
    const one = path.match(/^\/repos\/acme\/core\/issues\/(\d+)$/);
    if (one) {
      const item = state.issues.find(i => i.number === Number(one[1]));
      return item ? json(item) : json({ message: "Not Found" }, { status: 404 });
    }
    if (path === "/repos/acme/core/issues/1/comments") {
      return json([
        { user: { login: "bob" }, body: "Reproduced on Linux", created_at: "2026-01-01T09:30:00Z" },
        { user: { login: "alice" }, body: "Thanks", created_at: "2026-01-01T09:40:00Z" },
      ]);
    }
    if (path === "/repos/acme/core/pulls/2") {
      return json({ number: 2, title: "Fix crash", body: "Fixes #1", state: "closed", merged_at: "2026-01-02T10:00:00Z", comments: 0, review_comments: 1, updated_at: "2026-01-02T10:00:00Z", html_url: "https://github.com/acme/core/pull/2", user: { login: "bob" }, base: { ref: "main" }, head: { ref: "fix" } });
    }
    if (path === "/repos/acme/core/pulls/2/comments") return json([{ user: { login: "alice" }, body: "Nice guard", path: "src/a.ts", created_at: "2026-01-02T09:30:00Z" }]);
    if (path === "/repos/acme/core/pulls/2/reviews") return json([{ user: { login: "alice" }, state: "APPROVED", body: "LGTM", submitted_at: "2026-01-02T09:45:00Z" }]);
    if (path === "/repos/acme/core/releases") return json(state.releases);
    if (path === "/repos/acme/site/releases") return json([]);
    if (path.endsWith("/git/trees/main")) {
      return path.includes("/core/")
        ? json({ sha: state.treeSha, truncated: false, tree: state.tree })
        : json({ sha: "site-tree", truncated: false, tree: [{ path: "README.md", type: "blob", sha: "site-readme", size: 10 }] });
    }
    if (path.includes("/git/blobs/")) {
      const sha = path.split("/").pop()!;
      return json({ sha, encoding: "base64", content: b64(`# ${sha}\n\nContent of ${sha} for the docs index.`) });
    }
    if (path.endsWith("/commits")) return json([{ commit: { committer: { date: "2025-12-24T12:00:00Z" } } }]);
    if (path === "/graphql") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query: string };
      if (body.query.includes("orderBy")) {
        return json({ data: { repository: { discussions: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
          id: "D1", number: 5, title: "Roadmap ideas", body: "What next?", url: "https://github.com/acme/core/discussions/5",
          createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z", author: { login: "alice" }, category: { name: "Ideas" }, answer: null,
          comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: "C1", body: "Plugins", createdAt: "2026-01-02T00:00:00Z", author: { login: "bob" }, replies: { nodes: [] } }] },
        }] } } } });
      }
      return json({ data: { repository: { discussions: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ number: 5 }] } } } });
    }
    return json({ message: `Not Found ${path}` }, { status: 404 });
  };
  return { fetch: fetchImpl as typeof fetch, state, requests };
}

describeDb("GitHub connector (Postgres, GitHub API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const login = `octo-${randomUUID().slice(0, 8)}`;
  let gh: ReturnType<typeof fakeGitHub>;
  const sleep = vi.fn(async () => {});

  beforeAll(async () => {
    fx = await createWorkspaceFixture("github");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: encrypt("gho_test"), config: { login, selectedRepos: [] } } });
    gh = fakeGitHub(login);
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
    const result = await runGitHubSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: gh.fetch, sleep, continueLater: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded", error: result ? result.error : null });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });

  it("backfills every repo with pagination, maps access and provider timestamps", async () => {
    const result = await run("connect");
    expect(result).toEqual({ status: "succeeded" });
    expect(sleep).toHaveBeenCalled(); // waited out the rate limit, then carried on

    const all = await docs();
    const ids = all.map(d => d.externalId);
    expect(ids).toEqual(
      expect.arrayContaining([
        "gh:202:issue:1", "gh:202:pr:2", "gh:202:issue:3", "gh:202:discussion:5", "gh:202:release:71",
        "gh:202:file:README.md", "gh:202:file:docs/guide.md", "gh:101:file:README.md",
      ])
    );
    expect(ids).not.toContain("gh:202:file:src/index.ts");

    const issue = all.find(d => d.externalId === "gh:202:issue:1")!;
    expect(issue.rawContent).toContain("Reproduced on Linux");
    expect(issue.sourceUpdatedAt?.toISOString()).toBe("2026-01-01T10:00:00.000Z");
    expect(issue.aclMode).toBe("restricted");
    expect(issue.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort()).toEqual(
      ["email::alice@acme.test", "external_user:github:alice", "external_user:github:bob", `external_user:github:${login}`].sort()
    );
    const pr = all.find(d => d.externalId === "gh:202:pr:2")!;
    expect(pr.rawContent).toContain("State: merged");
    expect(pr.rawContent).toContain("Nice guard");
    expect(all.find(d => d.externalId === "gh:202:file:docs/guide.md")?.sourceUpdatedAt?.toISOString()).toBe("2025-12-24T12:00:00.000Z");
    const publicReadme = all.find(d => d.externalId === "gh:101:file:README.md")!;
    expect(publicReadme.aclMode).toBe("source");
    expect(publicReadme.access).toHaveLength(0);

    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    const cursor = readGitHubCursor(source.syncCursor);
    expect(cursor.repos["202"]).toMatchObject({ fullName: "acme/core", backfilled: true, treeSha: "tree-1", discussionsSince: "2026-01-05T00:00:00Z" });
    expect(cursor.repos["202"].issuesSince).toBe("2026-01-03T09:59:59.000Z");
    const identity = await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "github", externalId: login } } });
    expect(identity?.userId).toBe(fx.user.id);
  });

  it("incremental runs ask only for changes since the cursor and skip unchanged items", async () => {
    gh.requests.length = 0;
    embed.mockClear();
    await run("schedule");
    const listing = gh.requests.find(r => r.startsWith("GET /repos/acme/core/issues?") && r.includes("sort=updated"));
    expect(listing).toContain("since=2026-01-03T09%3A59%3A59.000Z");
    expect(gh.requests.some(r => r.includes("/issues/3/comments") || r.includes("/pulls/2/reviews"))).toBe(false);
    expect(gh.requests.some(r => r.includes("/git/blobs/"))).toBe(false); // tree unchanged
    expect(embed).not.toHaveBeenCalled();
  });

  it("removes deleted issues, releases and docs files on a full (manual) run", async () => {
    gh.state.issues = gh.state.issues.filter(i => i.number !== 3);
    gh.state.releases = [];
    gh.state.tree = gh.state.tree.filter(f => f.path !== "docs/guide.md");
    gh.state.treeSha = "tree-2";
    await run("manual");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).not.toContain("gh:202:issue:3");
    expect(ids).not.toContain("gh:202:release:71");
    expect(ids).not.toContain("gh:202:file:docs/guide.md");
    expect(ids).toContain("gh:202:issue:1");
  });

  it("webhook hints refetch a single item even when its timestamp is unchanged", async () => {
    gh.requests.length = 0;
    await run("webhook", { provider: "github", repos: { "202": { fullName: "acme/core", issues: [1] } } });
    expect(gh.requests.some(r => r.startsWith("GET /repos/acme/core/issues/1?"))).toBe(true);
    expect(gh.requests.some(r => r.includes("/repos/acme/core/issues/1/comments"))).toBe(true);
    expect(gh.requests.some(r => r.startsWith("GET /user/repos"))).toBe(false); // hinted runs do not list every repo
  });

  it("drops the documents of repositories removed from the picker", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { login, selectedRepos: ["acme/site"] } } });
    await run("schedule");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids.some(id => id.startsWith("gh:202:"))).toBe(false);
    expect(ids).toContain("gh:101:file:README.md");
    const cursor = readGitHubCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);
    expect(Object.keys(cursor.repos)).toEqual(["101"]);
  });

  it("fails with a reconnect message when the token is revoked", async () => {
    const revoked = (async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })) as unknown as typeof fetch;
    const r = await startSyncRun({ sourceId: fx.source.id, trigger: "manual" });
    await expect(runGitHubSync(fx.source.id, { runId: r.id, trigger: "manual" }, { fetch: revoked, sleep })).rejects.toThrow(/Reconnect GitHub/);
    await finishSyncRun(r.id, { status: "failed", error: "revoked" });
  });
});

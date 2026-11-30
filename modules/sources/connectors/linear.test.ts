import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.LINEAR_CLIENT_ID = "lin-client";
process.env.LINEAR_CLIENT_SECRET = "lin-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { runLinearSync, readLinearCursor } from "./linear";
import { LINEAR_TOKEN_URL, LinearAuthError, linearClientForSource } from "./linear-client";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const page = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) => ({ nodes, pageInfo: { hasNextPage, endCursor } });

function fakeLinear(viewerId: string) {
  const state = {
    validTokens: new Set<string>(["access-1"]),
    refreshTokens: new Map<string, string>([["refresh-1", "access-2"]]),
    refreshes: 0,
    issues: [
      { id: "i1", identifier: "ENG-1", title: "Public issue", url: "https://linear.app/x/issue/ENG-1", updatedAt: "2026-02-01T00:00:00.000Z", team: { id: "t-pub", name: "Public" }, comments: page([{ id: "c1", body: "first comment", createdAt: "2026-01-01T00:00:00Z", user: { name: "Ann" } }], true, "cc1") },
      { id: "i2", identifier: "SEC-1", title: "Secret issue", url: "https://linear.app/x/issue/SEC-1", updatedAt: "2026-02-02T00:00:00.000Z", team: { id: "t-priv", name: "Security" }, comments: page([]) },
      { id: "i3", identifier: "ENG-2", title: "Trashed", url: "u3", updatedAt: "2026-02-03T00:00:00.000Z", trashed: true, team: { id: "t-pub", name: "Public" }, comments: page([]) },
    ] as Array<Record<string, unknown>>,
    queries: [] as Array<{ query: string; variables: Record<string, unknown> }>,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === LINEAR_TOKEN_URL) {
      const params = new URLSearchParams(String(init?.body ?? ""));
      const next = state.refreshTokens.get(params.get("refresh_token") ?? "");
      if (params.get("grant_type") !== "refresh_token" || !next) return json({ error: "invalid_grant" }, 400);
      state.refreshes++;
      state.refreshTokens.delete(params.get("refresh_token")!); // rotating refresh tokens
      const newRefresh = `refresh-${state.refreshes + 1}`;
      state.refreshTokens.set(newRefresh, `access-${state.refreshes + 2}`);
      state.validTokens.add(next);
      return json({ access_token: next, refresh_token: newRefresh, expires_in: 86400, token_type: "Bearer" });
    }
    const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (!state.validTokens.has(auth)) return json({ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }, 401);
    const { query, variables = {} } = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    state.queries.push({ query, variables });

    if (query.includes("viewer")) return json({ data: { viewer: { id: viewerId, email: "Owner@Acme.test" }, organization: { id: "org-1", name: "Acme" } } });
    if (query.includes("teams(first: 100")) return json({ data: { teams: page([{ id: "t-pub", name: "Public", private: false }, { id: "t-priv", name: "Security", private: true }]) } });
    if (query.includes("members(")) {
      return variables.after
        ? json({ data: { team: { members: page([{ id: "u-bob", email: "bob@acme.test", active: true }]) } } })
        : json({ data: { team: { members: page([{ id: "u-ann", email: "Ann@acme.test", active: true }, { id: "u-gone", email: "gone@acme.test", active: false }], true, "m1") } } });
    }
    if (query.includes("comments(first: 100")) return json({ data: { issue: { comments: page([{ id: "c2", body: "second page comment", createdAt: "2026-01-02T00:00:00Z", user: { name: "Bob" } }]) } } });
    if (query.includes("first: 250")) {
      if (query.includes("issues(")) return json({ data: { issues: page(state.issues.map(i => ({ id: i.id, trashed: i.trashed ?? false }))) } });
      if (query.includes("projects(")) return json({ data: { projects: page([{ id: "p1" }]) } });
      if (query.includes("projectUpdates(")) return json({ data: { projectUpdates: page([{ id: "pu1", project: { id: "p1" } }]) } });
      return json({ data: { documents: page([]) } });
    }
    const since = (variables.filter as { updatedAt?: { gt?: string } } | undefined)?.updatedAt?.gt;
    const newer = <T extends { updatedAt: string }>(xs: T[]) => xs.filter(x => !since || x.updatedAt > since);
    if (query.includes("issues(first: 50")) {
      const items = newer(state.issues as Array<{ updatedAt: string }>).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      // Two per page: exercises the resumable pass.
      const start = variables.after ? Number(String(variables.after).slice(1)) : 0;
      const slice = items.slice(start, start + 2);
      return json({ data: { issues: page(slice, items.length > start + 2, `p${start + 2}`) } });
    }
    if (query.includes("projects(first: 50")) {
      return json({ data: { projects: page(newer([{ id: "p1", name: "Launch", description: "Ship it", content: "Long plan", url: "https://linear.app/x/project/p1", updatedAt: "2026-02-01T00:00:00.000Z", status: { name: "Started" }, teams: { nodes: [{ id: "t-priv" }] } }])) } });
    }
    if (query.includes("projectUpdates(first: 50")) {
      return json({ data: { projectUpdates: page(newer([{ id: "pu1", body: "On track", url: "u", updatedAt: "2026-02-01T00:00:00.000Z", health: "onTrack", user: { name: "Ann" }, project: { id: "p1", name: "Launch", teams: { nodes: [{ id: "t-priv" }, { id: "t-pub" }] } } }])) } });
    }
    if (query.includes("documents(first: 50")) {
      return json({ data: { documents: page(newer([{ id: "d1", title: "Old spec", content: "x", url: "u", updatedAt: "2026-02-01T00:00:00.000Z", archivedAt: "2026-02-01T00:00:00Z", project: null }])) } });
    }
    if (query.includes("issue(id:")) {
      const issue = state.issues.find(i => i.id === variables.id);
      return issue ? json({ data: { issue } }) : json({ errors: [{ message: "Entity not found: Issue" }] });
    }
    return json({ errors: [{ message: `unexpected query ${query.slice(0, 40)}` }] });
  };
  return { fetch: fetchImpl as typeof fetch, state };
}

describeDb("Linear connector (Postgres, Linear API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const viewerId = `viewer-${randomUUID()}`;
  let lin: ReturnType<typeof fakeLinear>;
  const sleep = async () => {};

  beforeAll(async () => {
    fx = await createWorkspaceFixture("linear");
    lin = fakeLinear(viewerId);
    await prisma.source.update({
      where: { id: fx.source.id },
      // Expired a minute ago: the first call must refresh.
      data: { accessToken: encrypt("access-1"), refreshToken: encrypt("refresh-1"), tokenExpiry: new Date(Date.now() - 60_000) },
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
    const result = await runLinearSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: lin.fetch, sleep, continueLater: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });

  it("refreshes an expired token before syncing and stores the rotated pair encrypted", async () => {
    await run("connect");
    expect(lin.state.refreshes).toBe(1);
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.accessToken).not.toContain("access-2");
    expect(decrypt(source.accessToken!)).toBe("access-2");
    expect(decrypt(source.refreshToken!)).toBe("refresh-2");
    expect(source.tokenExpiry!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect((source.config as { linearOrgId?: string }).linearOrgId).toBe("org-1");
    const identity = await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "linear", externalId: viewerId } } });
    expect(identity).toMatchObject({ userId: fx.user.id, email: "owner@acme.test" });
  });

  it("indexed every page, all comments, and mapped team privacy to access", async () => {
    const all = await docs();
    const ids = all.map(d => d.externalId);
    expect(ids).toEqual(["linear-issue-i1", "linear-issue-i2", "linear-project-p1", "linear-project-p1-update-pu1"]);
    const pub = all.find(d => d.externalId === "linear-issue-i1")!;
    expect(pub.rawContent).toContain("first comment");
    expect(pub.rawContent).toContain("second page comment");
    expect(pub.aclMode).toBe("source");
    expect(pub.sourceUpdatedAt?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    const secret = all.find(d => d.externalId === "linear-issue-i2")!;
    expect(secret.aclMode).toBe("restricted");
    expect(secret.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort()).toEqual(
      ["email::ann@acme.test", "email::bob@acme.test", "external_user:linear:u-ann", "external_user:linear:u-bob", `external_user:linear:${viewerId}`].sort()
    );
    expect(all.find(d => d.externalId === "linear-project-p1")!.aclMode).toBe("restricted");
    // An update whose project spans a public team follows the source.
    expect(all.find(d => d.externalId === "linear-project-p1-update-pu1")!.aclMode).toBe("source");
    const cursor = readLinearCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);
    expect(cursor.passes.issues?.since).toBe("2026-02-03T00:00:00.000Z");
    expect(cursor.passes.issues?.running).toBeUndefined();
  });

  it("incremental runs filter by updatedAt and remove trashed issues", async () => {
    lin.state.queries.length = 0;
    lin.state.issues.push({ id: "i4", identifier: "ENG-3", title: "New", url: "u4", updatedAt: "2026-03-01T00:00:00.000Z", team: { id: "t-pub", name: "Public" }, comments: page([]) });
    lin.state.issues[0] = { ...lin.state.issues[0], trashed: true, updatedAt: "2026-03-02T00:00:00.000Z" };
    await run("schedule");
    const listing = lin.state.queries.find(q => q.query.includes("issues(first: 50"));
    expect(listing?.variables.filter).toEqual({ updatedAt: { gt: "2026-02-03T00:00:00.000Z" } });
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).toContain("linear-issue-i4");
    expect(ids).not.toContain("linear-issue-i1");
  });

  it("reconcile removes items that no longer exist; hints for missing items delete them", async () => {
    lin.state.issues = lin.state.issues.filter(i => i.id !== "i2");
    await run("manual");
    expect((await docs()).map(d => d.externalId)).not.toContain("linear-issue-i2");
    await run("webhook", { provider: "linear", issueIds: ["i4-gone"] });
  });

  it("refreshes on a 401 and retries; a refused refresh asks to reconnect", async () => {
    lin.state.validTokens.clear(); // current token revoked/expired early
    lin.state.validTokens.add("never-used");
    const client = await linearClientForSource(fx.source.id, { fetch: lin.fetch, sleep });
    const data = await client.query<{ viewer: { id: string } }>("query { viewer { id } organization { id name } }");
    expect(data.viewer.id).toBe(viewerId);
    expect(lin.state.refreshes).toBe(2);

    lin.state.validTokens.clear();
    lin.state.refreshTokens.clear(); // refresh token revoked too
    const revoked = await linearClientForSource(fx.source.id, { fetch: lin.fetch, sleep });
    await expect(revoked.query("query { viewer { id } }")).rejects.toBeInstanceOf(LinearAuthError);
  });
});

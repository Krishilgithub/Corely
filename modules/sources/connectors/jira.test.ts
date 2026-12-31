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
import { runJiraSync, readJiraCursor, jiraIssueText, parseJiraDate, findFieldIds } from "./jira";
import { ensureJiraWebhooks } from "./atlassian-webhooks";
import type { AtlassianClient } from "./atlassian-client";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const adf = (text: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

type Issue = { id: string; key: string; fields: Record<string, unknown> };

function fakeJira(cloudId: string) {
  const base = `https://api.atlassian.com/ex/jira/${cloudId}`;
  const issue = (id: string, key: string, project: string, updated: string, extra: Record<string, unknown> = {}): Issue => ({
    id,
    key,
    fields: {
      summary: `Summary ${key}`,
      description: adf(`Description of ${key}`),
      status: { name: "To Do", statusCategory: { name: "To Do" } },
      issuetype: { name: "Task" },
      project: { id: project, key: key.split("-")[0], name: `Project ${key.split("-")[0]}` },
      updated,
      created: "2026-01-01T00:00:00.000+0000",
      comment: { comments: [], total: 0 },
      ...extra,
    },
  });
  const state = {
    issues: [
      issue("1", "OPEN-1", "100", "2026-02-01T10:00:00.000+0000", {
        labels: ["backend"],
        components: [{ name: "API" }],
        customfield_10020: [{ name: "Sprint 7", state: "active" }],
        parent: { key: "OPEN-9", fields: { summary: "Big epic", issuetype: { name: "Epic" } } },
        assignee: { accountId: "dev1", displayName: "Dev One" },
        comment: { comments: [{ id: "c1", body: adf("first comment"), created: "2026-01-02T00:00:00.000+0000", author: { displayName: "Ann" } }], total: 2 },
      }),
      issue("2", "SEC-1", "200", "2026-02-02T10:00:00.000+0000"),
      issue("3", "SEC-2", "200", "2026-02-03T10:00:00.000+0000", { security: { id: "10100", name: "Execs" } }),
      issue("4", "ROLE-1", "300", "2026-02-04T10:00:00.000+0000"),
    ] as Issue[],
    secReaders: [
      { accountId: "dev1", accountType: "atlassian", active: true },
      { accountId: "dev2", accountType: "atlassian", active: true, emailAddress: "Dev2@Acme.test" },
      { accountId: "bot", accountType: "app", active: true },
    ],
    searches: [] as Array<{ jql: string; nextPageToken?: string }>,
    calls: [] as string[],
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer jira-token");
    const path = url.href.slice(base.length).split("?")[0];
    state.calls.push(`${init?.method ?? "GET"} ${path}`);
    const q = url.searchParams;
    if (path === "/rest/api/3/myself") return json({ accountId: "jira-owner", emailAddress: "Owner@Acme.test", timeZone: "UTC" });
    if (path === "/rest/api/3/field") return json([{ id: "customfield_10020", name: "Sprint", schema: { custom: "com.pyxis.greenhopper.jira:gh-sprint" } }, { id: "summary", name: "Summary" }]);
    if (path === "/rest/api/3/project/search")
      return json({ isLast: true, values: [{ id: "100", key: "OPEN", name: "Open project", description: "Everyone works here", lead: { displayName: "Lead" } }, { id: "200", key: "SEC", name: "Secure" }, { id: "300", key: "ROLE", name: "Roles" }] });
    if (path === "/rest/api/3/user/permission/search") {
      const key = q.get("projectKey");
      if (key === "OPEN") return json(Array.from({ length: 5 }, (_, i) => ({ accountId: `u${i}`, accountType: "atlassian" })));
      if (key === "SEC") return json(state.secReaders);
      return json({ errorMessages: ["forbidden"] }, 403);
    }
    if (path === "/rest/api/3/project/ROLE/role") return json({ Developers: `${base}/rest/api/3/project/300/role/10002` });
    if (path === "/rest/api/3/project/ROLE/role/10002")
      return json({ actors: [{ type: "atlassian-user-role-actor", actorUser: { accountId: "dev3" } }, { type: "atlassian-group-role-actor", actorGroup: { groupId: "g-role", name: "role-group" } }] });
    if (path === "/rest/api/3/group/member") return json({ isLast: true, total: 1, values: [{ accountId: "dev4", accountType: "atlassian", active: true, emailAddress: "dev4@acme.test" }] });
    if (path === "/rest/api/3/user/viewissue/search") return json([{ accountId: "dev1", accountType: "atlassian" }]);
    if (path === "/rest/api/3/issue/1/comment")
      return json({
        total: 2,
        comments: [
          { id: "c1", body: adf("first comment"), created: "2026-01-02T00:00:00.000+0000", author: { displayName: "Ann" } },
          { id: "c2", body: adf("admins only"), created: "2026-01-03T00:00:00.000+0000", author: { displayName: "Boss" }, visibility: { type: "role", value: "Administrators" } },
        ],
      });
    if (path === "/rest/api/3/search/jql") {
      const body = JSON.parse(String(init?.body)) as { jql: string; nextPageToken?: string; fields: string[] };
      state.searches.push({ jql: body.jql, nextPageToken: body.nextPageToken });
      const ids = /^id IN \(([^)]*)\)/.exec(body.jql)?.[1];
      if (ids) {
        const wanted = ids.split(",");
        return json({ isLast: true, issues: state.issues.filter(i => wanted.includes(i.id)) });
      }
      const projects = /^project = (\d+)/.exec(body.jql)?.[1];
      if (projects) {
        const wanted = [projects];
        return json({ isLast: true, issues: state.issues.filter(i => wanted.includes((i.fields.project as { id: string }).id)).map(i => ({ id: i.id, key: i.key, fields: { updated: i.fields.updated } })) });
      }
      const since = /^updated >= "([^"]+)"/.exec(body.jql)?.[1];
      const sinceMs = since ? Date.parse(since.replace(/\//g, "-").replace(" ", "T") + ":00Z") : 0;
      const items = state.issues
        .filter(i => parseJiraDate(i.fields.updated as string)!.getTime() >= sinceMs)
        .sort((a, b) => String(a.fields.updated).localeCompare(String(b.fields.updated)));
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const slice = items.slice(start, start + 2); // small pages exercise nextPageToken paging
      const more = items.length > start + 2;
      return json({ issues: slice, isLast: !more, ...(more ? { nextPageToken: String(start + 2) } : {}) });
    }
    return json({ errorMessages: [`unexpected ${path}`] }, 500);
  };
  return { fetch: fetchImpl as typeof fetch, state, issue };
}

describeDb("Jira connector (Postgres, Jira API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const cloudId = randomUUID();
  let jira: ReturnType<typeof fakeJira>;
  const ensureWebhooks = vi.fn(async () => {});
  const continueLater = vi.fn(async () => {});

  beforeAll(async () => {
    fx = await createWorkspaceFixture("jira");
    jira = fakeJira(cloudId);
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("jira-token"), refreshToken: encrypt("r"), tokenExpiry: new Date(Date.now() + 3600_000), config: { cloudId, siteUrl: "https://acme.atlassian.net" } },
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

  async function run(trigger: "connect" | "schedule" | "manual" | "webhook", hint?: unknown, budgetMs?: number) {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runJiraSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: jira.fetch, sleep: async () => {}, ensureWebhooks, continueLater, budgetMs });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const principals = (d: { access: Array<{ principalType: string; principalId: string }> }) => d.access.map(a => `${a.principalType}:${a.principalId}`).sort();

  it("backfills issues and projects with text, paging, comments and the owner's identity", async () => {
    const result = await run("connect");
    expect(result).toEqual({ status: "succeeded" });
    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual(["jira-issue-1", "jira-issue-2", "jira-issue-3", "jira-issue-4", "jira-project-100", "jira-project-200", "jira-project-300"]);

    const open = all.find(d => d.externalId === "jira-issue-1")!;
    expect(open.title).toBe("OPEN-1: Summary OPEN-1");
    expect(open.url).toBe("https://acme.atlassian.net/browse/OPEN-1");
    expect(open.sourceUpdatedAt?.toISOString()).toBe("2026-02-01T10:00:00.000Z");
    expect(open.rawContent).toContain("Description of OPEN-1");
    expect(open.rawContent).toContain("Sprint: Sprint 7 (active)");
    expect(open.rawContent).toContain("Epic: OPEN-9 Big epic");
    expect(open.rawContent).toContain("Labels: backend");
    expect(open.rawContent).toContain("Components: API");
    expect(open.rawContent).toContain("Ann: first comment");
    expect(open.rawContent).not.toContain("admins only"); // role-restricted comment
    expect(all.find(d => d.externalId === "jira-project-100")!.rawContent).toContain("Everyone works here");

    // nextPageToken paging: 4 issues in pages of 2.
    expect(jira.state.searches.filter(s => s.jql.startsWith("updated >=")).map(s => s.nextPageToken ?? null)).toEqual([null, "2"]);
    expect(readJiraCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).since).toBe("2026-02-04T10:00:00.000Z");
    const identity = await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "atlassian", externalId: "jira-owner" } } });
    expect(identity).toMatchObject({ userId: fx.user.id, email: "owner@acme.test" });
    expect(ensureWebhooks).toHaveBeenCalledWith(expect.anything(), fx.source.id, ["100", "200", "300"]);
    // A completed backfill counts as the first reconcile: no id listing on top.
    expect(jira.state.searches.some(s => s.jql.startsWith("project ="))).toBe(false);
    expect(readJiraCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).reconciledAt).toBeTruthy();
  });

  it("mirrors project permissions, security levels and the role-actor fallback", async () => {
    const all = await docs();
    const byId = (id: string) => all.find(d => d.externalId === id)!;
    // OPEN: more browsers than the cap (3) → company-wide.
    expect(byId("jira-issue-1").aclMode).toBe("source");
    // SEC: the users with Browse Projects (apps dropped) + their visible emails + the owner.
    expect(byId("jira-issue-2").aclMode).toBe("restricted");
    expect(principals(byId("jira-issue-2"))).toEqual(["email:dev2@acme.test", "external_user:dev1", "external_user:dev2", "external_user:jira-owner"]);
    expect(principals(byId("jira-project-200"))).toEqual(principals(byId("jira-issue-2")));
    // Security level: only who can browse that issue.
    expect(principals(byId("jira-issue-3"))).toEqual(["external_user:dev1", "external_user:jira-owner"]);
    // ROLE: permission search refused → role actors, groups expanded and kept.
    expect(principals(byId("jira-issue-4"))).toEqual(["email:dev4@acme.test", "external_group:g-role", "external_user:dev3", "external_user:dev4", "external_user:jira-owner"]);
  });

  it("skips unchanged issues on the next run and only re-reads the overlap window", async () => {
    jira.state.searches.length = 0;
    await run("schedule");
    expect(embed).not.toHaveBeenCalled();
    const incremental = jira.state.searches.find(s => s.jql.startsWith("updated >="))!;
    expect(incremental.jql).toBe('updated >= "2026/02/04 09:55" ORDER BY updated ASC');
  });

  it("re-applies a project's new permissions without re-embedding", async () => {
    jira.state.secReaders = [{ accountId: "dev1", accountType: "atlassian", active: true }];
    await run("schedule");
    expect(embed).not.toHaveBeenCalled();
    const sec1 = (await docs()).find(d => d.externalId === "jira-issue-2")!;
    expect(principals(sec1)).toEqual(["external_user:dev1", "external_user:jira-owner"]);
  });

  it("re-indexes changed issues and removes hinted issues that are gone", async () => {
    const i1 = jira.state.issues.find(i => i.id === "1")!;
    i1.fields = { ...i1.fields, summary: "Renamed", updated: "2026-03-01T08:00:00.000+0000" };
    jira.state.issues = jira.state.issues.filter(i => i.id !== "4");
    await run("webhook", { provider: "jira", issueIds: ["4", "1"] });
    const all = await docs();
    expect(all.find(d => d.externalId === "jira-issue-1")!.title).toBe("OPEN-1: Renamed");
    expect(all.some(d => d.externalId === "jira-issue-4")).toBe(false);
    expect(jira.state.searches.some(s => s.jql === "id IN (4,1)")).toBe(true);
  });

  it("reconciles deletions it was not told about", async () => {
    jira.state.issues = jira.state.issues.filter(i => i.id !== "2");
    await run("manual");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).not.toContain("jira-issue-2");
    expect(ids).toContain("jira-issue-3");
    expect(readJiraCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).reconcile).toBeUndefined();
  });

  it("resumes an unfinished reconcile with the projects it has not checked yet", async () => {
    const src = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    const cursor = readJiraCursor(src.syncCursor);
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: { ...cursor, reconcile: { startedAt: "2026-11-01T00:00:00.000Z", done: ["100", "200"] } } } });
    jira.state.searches.length = 0;
    await run("schedule");
    expect(jira.state.searches.filter(s => s.jql.startsWith("project =")).map(s => s.jql)).toEqual(["project = 300 ORDER BY created ASC"]);
    expect(readJiraCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).reconciledAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("stops at its time budget with the cursor saved and queues a continuation", async () => {
    const result = await run("schedule", undefined, -1);
    expect(result).toMatchObject({ status: "partial" });
    expect(continueLater).toHaveBeenCalledTimes(1);
  });
});

it("formats issue text without optional fields", () => {
  const text = jiraIssueText({ id: "9", key: "X-9", fields: { updated: "2026-01-01T00:00:00.000+0000" } }, []);
  expect(text).toContain("Issue: X-9");
  expect(text).toContain("Assignee: Unassigned");
  expect(text).toContain("No description provided.");
  expect(text).toContain("Comments: None");
  expect(findFieldIds([{ id: "customfield_1", name: "Epic Link", schema: { custom: "com.pyxis.greenhopper.jira:gh-epic-link" } }])).toEqual({ epicLink: "customfield_1" });
  expect(parseJiraDate("2026-11-30T10:05:00.000+0530")?.toISOString()).toBe("2026-11-30T04:35:00.000Z");
  expect(parseJiraDate("garbage")).toBeNull();
});

describeDb("Jira dynamic webhooks (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  beforeAll(async () => {
    fx = await createWorkspaceFixture("jira");
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  function fakeClient(calls: Array<{ method: string; path: string; body: unknown }>): AtlassianClient {
    let next = 500;
    const reply = async (path: string, init: { method?: string; body?: unknown } = {}) => {
      calls.push({ method: init.method ?? "GET", path, body: init.body });
      if (path === "/rest/api/3/webhook" && init.method === "POST") {
        const hooks = (init.body as { webhooks: unknown[] }).webhooks;
        return { webhookRegistrationResult: hooks.map(() => ({ createdWebhookId: next++ })) };
      }
      if (path === "/rest/api/3/webhook/refresh") return { expirationDate: "2027-01-30T00:00:00.000Z" };
      return {};
    };
    return { sourceId: fx.source.id, product: "jira", cloudId: "c", siteUrl: "", apiBase: "", json: reply as AtlassianClient["json"], jsonOrNull: reply as AtlassianClient["jsonOrNull"], raw: (async () => new Response()) as AtlassianClient["raw"] };
  }

  it("registers for the projects, refreshes near expiry and re-registers when projects change", async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const client = fakeClient(calls);
    const now = Date.parse("2026-12-01T00:00:00Z");
    const first = await ensureJiraWebhooks(client, fx.source.id, ["2", "1"], now);
    expect(first).toMatchObject({ ids: [500], projectIds: ["1", "2"], url: "https://noviant.krishilagrawal.dev/api/webhooks/atlassian" });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/rest/api/3/webhook" });
    expect((calls[0].body as { webhooks: Array<{ jqlFilter: string; events: string[] }> }).webhooks[0]).toMatchObject({ jqlFilter: "project IN (1, 2)", events: expect.arrayContaining(["jira:issue_deleted"]) });
    let config = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config as Record<string, unknown>;
    expect(config.jiraWebhookIds).toEqual([500]);

    calls.length = 0;
    await ensureJiraWebhooks(client, fx.source.id, ["1", "2"], now + 24 * 3600_000); // fresh: nothing to do
    expect(calls).toHaveLength(0);

    await ensureJiraWebhooks(client, fx.source.id, ["1", "2"], now + 25 * 24 * 3600_000); // near expiry: refresh
    expect(calls).toEqual([{ method: "PUT", path: "/rest/api/3/webhook/refresh", body: { webhookIds: [500] } }]);

    calls.length = 0;
    await ensureJiraWebhooks(client, fx.source.id, ["1", "2", "3"], now);
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(["DELETE /rest/api/3/webhook", "POST /rest/api/3/webhook"]);
    expect(calls[0].body).toEqual({ webhookIds: [500] });
    config = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config as Record<string, unknown>;
    expect(config.jiraWebhookIds).toEqual([501]);
  });
});

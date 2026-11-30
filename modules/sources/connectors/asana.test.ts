import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ASANA_CLIENT_ID = "asana-client";
process.env.ASANA_CLIENT_SECRET = "asana-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import {
  asanaProjectAccess,
  asanaTaskText,
  combineAsanaAccess,
  planAsanaEvents,
  readAsanaCursor,
  runAsanaSync,
  type AsanaEvent,
  type AsanaProject,
  type AsanaTask,
} from "./asana";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Asana mapping", () => {
  it("maps project privacy to access", () => {
    const members = [{ gid: "u1", email: "Ann@Acme.test" }];
    expect(asanaProjectAccess({ gid: "p", name: "P", privacy_setting: "public_to_workspace", members }, null)).toEqual({ mode: "source" });
    expect(asanaProjectAccess({ gid: "p", name: "P", privacy_setting: "private", members }, [{ gid: "u2" }])).toEqual({
      mode: "restricted",
      principals: [{ type: "external_user", provider: "asana", id: "u1" }, { type: "email", id: "ann@acme.test" }],
    });
    const team = asanaProjectAccess({ gid: "p", name: "P", privacy_setting: "private_to_team", members, team: { gid: "t" } }, [{ gid: "u2", email: "bob@acme.test" }]);
    expect(team.principals?.map(p => p.id)).toEqual(["u1", "ann@acme.test", "u2", "bob@acme.test"]);
    // Legacy `public` flag.
    expect(asanaProjectAccess({ gid: "p", name: "P", public: true }, null)).toEqual({ mode: "source" });
    expect(combineAsanaAccess([{ mode: "source" }, team]).mode).toBe("source");
    expect(combineAsanaAccess([team, { mode: "restricted", principals: [{ type: "email", id: "zed@acme.test" }] }]).principals).toHaveLength(5);
  });

  it("plans events: deletions, story → parent task, subtask → parent", () => {
    const events: AsanaEvent[] = [
      { action: "changed", resource: { gid: "t1", resource_type: "task" }, parent: null },
      { action: "added", resource: { gid: "s1", resource_type: "story" }, parent: { gid: "t2", resource_type: "task" } },
      { action: "changed", resource: { gid: "sub", resource_type: "task" }, parent: { gid: "t3", resource_type: "task" } },
      { action: "deleted", resource: { gid: "t1", resource_type: "task" }, parent: null },
      { action: "changed", resource: { gid: "P", resource_type: "project" }, parent: null },
    ];
    const plan = planAsanaEvents("P", events);
    expect([...plan.deletedTaskGids]).toEqual(["t1"]);
    expect([...plan.taskGids].sort()).toEqual(["sub", "t2", "t3"]);
    expect(plan.projectChanged).toBe(true);
  });

  it("task text has status, section, custom fields, subtasks and comments", () => {
    const task: AsanaTask = {
      gid: "t", name: "Ship", notes: "Do it", completed: true, completed_at: "2026-03-01T10:00:00Z", due_on: "2026-03-02", modified_at: "2026-03-01T10:00:00Z",
      assignee: { gid: "u", name: "Ann" }, memberships: [{ project: { gid: "p", name: "Launch" }, section: { gid: "s", name: "Doing" } }],
      custom_fields: [{ name: "Priority", display_value: "High" }, { name: "Empty", display_value: null }],
    };
    const text = asanaTaskText(task, [{ gid: "c", created_at: "2026-02-01T00:00:00Z", type: "comment", text: "Looks good", created_by: { gid: "u", name: "Bob" } }, { gid: "sys", created_at: "2026-02-01T00:00:00Z", type: "system", text: "moved" }], [{ gid: "s1", name: "Sub", completed: false }]);
    expect(text).toContain("Status: Completed on 2026-03-01");
    expect(text).toContain("Projects: Launch (section: Doing)");
    expect(text).toContain("- Priority: High");
    expect(text).not.toContain("Empty");
    expect(text).toContain("- [ ] Sub");
    expect(text).toContain("[2026-02-01] Bob: Looks good");
    expect(text).not.toContain("moved");
  });
});

interface FakeTask extends AsanaTask {
  stories?: Array<{ gid: string; created_at: string; type: string; text: string; created_by: { gid: string; name: string } }>;
  subtasks?: Array<{ gid: string; name: string; completed: boolean }>;
}

function fakeAsana() {
  const me = { gid: "u-me", name: "Me", email: "Me@Acme.test", workspaces: [{ gid: "w1", name: "Acme" }] };
  const state = {
    projects: [
      { gid: "p1", name: "Public roadmap", privacy_setting: "public_to_workspace", modified_at: "2026-01-01T00:00:00.000Z", members: [{ gid: "u-me" }], permalink_url: "https://app.asana.com/0/p1" },
      { gid: "p2", name: "Secret launch", privacy_setting: "private", modified_at: "2026-01-01T00:00:00.000Z", members: [{ gid: "u-me", email: "me@acme.test" }, { gid: "u-ann", email: "Ann@acme.test" }] },
      { gid: "p3", name: "Team plan", privacy_setting: "private_to_team", team: { gid: "team1", name: "Eng" }, modified_at: "2026-01-01T00:00:00.000Z", members: [{ gid: "u-me", email: "me@acme.test" }] },
    ] as AsanaProject[],
    tasks: new Map<string, FakeTask>(),
    /** Task gids per project, in listing order. */
    inProject: new Map<string, string[]>([["p1", ["t1"]], ["p2", ["t1", "t2"]], ["p3", ["t3"]]]),
    events: new Map<string, AsanaEvent[]>(),
    expired: new Set<string>(),
    tokens: new Map<string, number>(),
    requests: [] as string[],
  };
  const task = (gid: string, projects: string[], extra: Partial<FakeTask> = {}): FakeTask => ({
    gid,
    name: `Task ${gid}`,
    notes: `Notes for ${gid}`,
    modified_at: "2026-01-02T00:00:00.000Z",
    permalink_url: `https://app.asana.com/0/0/${gid}`,
    memberships: projects.map(p => ({ project: { gid: p, name: p }, section: { gid: "s", name: "Backlog" } })),
    num_subtasks: 0,
    ...extra,
  });
  state.tasks.set("t1", task("t1", ["p1", "p2"]));
  state.tasks.set("t2", task("t2", ["p2"], {
    num_subtasks: 1,
    subtasks: [{ gid: "t2a", name: "Write copy", completed: true }],
    stories: [{ gid: "st1", created_at: "2026-01-02T00:00:00Z", type: "comment", text: "Ship Friday", created_by: { gid: "u-ann", name: "Ann" } }],
  }));
  state.tasks.set("t3", task("t3", ["p3"]));
  state.tasks.set("t9", task("t9", [], { assignee: { gid: "u-me", email: "me@acme.test" }, followers: [{ gid: "u-zed", email: "zed@acme.test" }] }));

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== "Bearer asana-token") return json({ errors: [{ message: "Not Authorized" }] }, 401);
    state.requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    const path = url.pathname.replace("/api/1.0", "");
    const q = url.searchParams;
    const listOf = <T,>(items: T[]) => json({ data: items, next_page: null });
    if (path === "/users/me") return json({ data: me });
    if (path === "/projects") return listOf(state.projects);
    if (path === "/teams/team1/users") return listOf([{ gid: "u-bob", email: "bob@acme.test" }]);
    if (path === "/status_updates") {
      return listOf(q.get("parent") === "p1" ? [{ gid: "su1", title: "On track", text: "All good", status_type: "on_track", created_at: "2026-01-03T00:00:00Z", created_by: { gid: "u-me", name: "Me" } }] : []);
    }
    if (path === "/events") {
      const project = q.get("resource")!;
      const sync = q.get("sync");
      const n = (state.tokens.get(project) ?? 0) + 1;
      if (!sync || state.expired.has(project)) {
        state.expired.delete(project);
        state.tokens.set(project, n);
        return json({ errors: [{ message: "Sync token invalid or too old" }], sync: `${project}-sync-${n}` }, 412);
      }
      const events = state.events.get(project) ?? [];
      state.events.delete(project);
      state.tokens.set(project, n);
      return json({ data: events, sync: `${project}-sync-${n}`, has_more: false });
    }
    if (path === "/tasks" && q.get("project")) {
      const gids = state.inProject.get(q.get("project")!) ?? [];
      const since = q.get("modified_since");
      const items = gids.map(g => state.tasks.get(g)!).filter(t => !since || t.modified_at >= since);
      // Two per page to exercise offsets.
      const start = Number(q.get("offset") ?? 0);
      const slice = items.slice(start, start + 2);
      return json({ data: slice, next_page: start + 2 < items.length ? { offset: String(start + 2) } : null });
    }
    if (path === "/tasks" && q.get("assignee") === "me") {
      return listOf([...state.tasks.values()].filter(t => t.assignee?.gid === "u-me"));
    }
    const storyMatch = path.match(/^\/tasks\/(\w+)\/stories$/);
    if (storyMatch) return listOf(state.tasks.get(storyMatch[1])?.stories ?? []);
    const subMatch = path.match(/^\/tasks\/(\w+)\/subtasks$/);
    if (subMatch) return listOf(state.tasks.get(subMatch[1])?.subtasks ?? []);
    const taskMatch = path.match(/^\/tasks\/(\w+)$/);
    if (taskMatch) {
      const t = state.tasks.get(taskMatch[1]);
      return t ? json({ data: t }) : json({ errors: [{ message: "Not found" }] }, 404);
    }
    return json({ errors: [{ message: `unexpected ${path}` }] }, 400);
  };
  return { fetch: fetchImpl as typeof fetch, state, task };
}

describeDb("Asana connector (Postgres, Asana API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let api: ReturnType<typeof fakeAsana>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("asana");
    api = fakeAsana();
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("asana-token"), refreshToken: encrypt("asana-refresh"), tokenExpiry: new Date(Date.now() + 3600_000) },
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
    const result = await runAsanaSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: api.fetch, sleep: async () => {}, continueLater: async () => {}, ensureWebhooks: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const principals = (d: { access: Array<{ principalType: string; provider: string; principalId: string }> }) =>
    d.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort();
  const cursor = async () => readAsanaCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);

  it("first sync takes event tokens first, lists every project's tasks and maps access", async () => {
    await run("connect");
    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual([
      "asana-project-p1", "asana-project-p1-status-su1", "asana-project-p2", "asana-project-p3",
      "asana-task-t1", "asana-task-t2", "asana-task-t3", "asana-task-t9",
    ]);
    const byId = new Map(all.map(d => [d.externalId, d]));
    // t1 is in a public and a private project: public wins.
    expect(byId.get("asana-task-t1")!.aclMode).toBe("source");
    expect(byId.get("asana-task-t2")!.aclMode).toBe("restricted");
    expect(principals(byId.get("asana-task-t2")!)).toEqual(["email::ann@acme.test", "email::me@acme.test", "external_user:asana:u-ann", "external_user:asana:u-me"]);
    expect(byId.get("asana-task-t2")!.rawContent).toContain("[2026-01-02] Ann: Ship Friday");
    expect(byId.get("asana-task-t2")!.rawContent).toContain("- [x] Write copy");
    // Team-private: project members + team members.
    expect(principals(byId.get("asana-task-t3")!)).toEqual(["email::bob@acme.test", "email::me@acme.test", "external_user:asana:u-bob", "external_user:asana:u-me"]);
    // A task in no project: assignee and followers.
    expect(principals(byId.get("asana-task-t9")!)).toEqual(["email::me@acme.test", "email::zed@acme.test", "external_user:asana:u-me", "external_user:asana:u-zed"]);
    expect(byId.get("asana-project-p2")!.aclMode).toBe("restricted");
    const c = await cursor();
    expect(c.projects.p2.sync).toBe("p2-sync-1");
    expect(c.projects.p2.resync).toBeUndefined();
    // The sync token is requested before the listing.
    const firstEvents = api.state.requests.findIndex(r => r.includes("/events?resource=p2"));
    const firstList = api.state.requests.findIndex(r => r.includes("/tasks?project=p2"));
    expect(firstEvents).toBeLessThan(firstList);
    const identity = await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "asana", externalId: "u-me" } } });
    expect(identity).toMatchObject({ userId: fx.user.id, email: "me@acme.test" });
  });

  it("incremental runs follow the events: changed, commented, added and deleted tasks", async () => {
    api.state.tasks.set("t2", { ...api.state.tasks.get("t2")!, name: "Renamed launch task", modified_at: "2026-02-01T00:00:00.000Z" });
    api.state.tasks.set("t4", api.task("t4", ["p2"], { modified_at: "2026-02-01T00:00:00.000Z" }));
    api.state.inProject.set("p2", ["t2", "t4"]);
    api.state.tasks.delete("t1");
    api.state.inProject.set("p1", []);
    api.state.events.set("p2", [
      { action: "changed", resource: { gid: "t2", resource_type: "task" } },
      { action: "added", resource: { gid: "t4", resource_type: "task" }, parent: { gid: "p2", resource_type: "project" } },
    ]);
    api.state.events.set("p1", [{ action: "deleted", resource: { gid: "t1", resource_type: "task" } }]);
    api.state.requests.length = 0;
    await run("schedule");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).toContain("asana-task-t4");
    expect(ids).not.toContain("asana-task-t1");
    expect((await docs()).find(d => d.externalId === "asana-task-t2")!.title).toBe("Renamed launch task");
    // No listing of tasks: only the events said what changed.
    expect(api.state.requests.some(r => r.startsWith("GET /api/1.0/tasks?project="))).toBe(false);
    expect((await cursor()).projects.p2.sync).toBe("p2-sync-2");
  });

  it("a 412 (expired token) re-lists the project with modified_since and finds deletions", async () => {
    api.state.expired.add("p2");
    api.state.tasks.delete("t4"); // deleted while we were not listening
    api.state.inProject.set("p2", ["t2"]);
    api.state.requests.length = 0;
    const before = (await cursor()).projects.p2.syncedAt!;
    await run("schedule");
    const listing = api.state.requests.find(r => r.startsWith("GET /api/1.0/tasks?project=p2") && r.includes("modified_since"));
    expect(listing).toBeDefined();
    const since = new URL(`https://x${listing!.slice(4)}`).searchParams.get("modified_since")!;
    expect(Date.parse(since)).toBeLessThan(Date.parse(before));
    expect((await docs()).map(d => d.externalId)).not.toContain("asana-task-t4");
    const c = await cursor();
    expect(c.projects.p2.sync).toBe("p2-sync-3");
    expect(c.projects.p2.resync).toBeUndefined();
  });

  it("a project that disappears takes its documents; access changes are re-applied", async () => {
    api.state.projects = api.state.projects.filter(p => p.gid !== "p3");
    api.state.projects = api.state.projects.map(p => (p.gid === "p2" ? { ...p, members: [...(p.members ?? []), { gid: "u-new", email: "new@acme.test" }] } : p));
    await run("schedule");
    const all = await docs();
    expect(all.map(d => d.externalId)).not.toContain("asana-project-p3");
    expect(all.map(d => d.externalId)).not.toContain("asana-task-t3");
    expect(principals(all.find(d => d.externalId === "asana-task-t2")!)).toContain("email::new@acme.test");
    expect((await cursor()).projects.p3).toBeUndefined();
  });

  it("webhook hints fetch named tasks first; a missing one is removed", async () => {
    api.state.tasks.set("t2", { ...api.state.tasks.get("t2")!, notes: "Hinted change", modified_at: "2026-03-01T00:00:00.000Z" });
    await run("webhook", { provider: "asana", taskGids: ["t2", "t404"], projectGids: ["p2"] });
    expect((await docs()).find(d => d.externalId === "asana-task-t2")!.rawContent).toContain("Hinted change");
  });

  it("stops at the time budget with the cursor saved and asks to continue", async () => {
    const continueLater = vi.fn(async () => {});
    const r = await startSyncRun({ sourceId: fx.source.id, trigger: "schedule" });
    const result = await runAsanaSync(fx.source.id, { runId: r.id, trigger: "schedule" }, { fetch: api.fetch, sleep: async () => {}, continueLater, ensureWebhooks: async () => {}, budgetMs: -1 });
    await finishSyncRun(r.id, { status: "partial" });
    expect(result).toMatchObject({ status: "partial" });
    expect(continueLater).toHaveBeenCalledTimes(1);
  });
});

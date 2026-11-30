/** Jira/Confluence actions: input validation, request payloads and connection rules (mocked HTTP, DB for sources). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ATLASSIAN_CLIENT_ID = "atl-client";
process.env.ATLASSIAN_CLIENT_SECRET = "atl-secret";

import { describeDb } from "@/lib/test-utils";
import { getAction, validateActionInput } from "../registry";
import { PermanentActionError, type ActionActor } from "../types";
import { confluenceCreatePageBody, jiraCreateIssueBody, pickTransition } from "./atlassian";

describe("Atlassian action inputs and payloads", () => {
  it("validates Jira and Confluence inputs", () => {
    expect(validateActionInput("jira.create_issue", { project: "ENG", summary: "Fix login" })).toMatchObject({ ok: true, value: { issueType: "Task" } });
    expect(validateActionInput("jira.create_issue", { project: "ENG; DROP", summary: "x" }).ok).toBe(false);
    expect(validateActionInput("jira.create_issue", { project: "ENG", summary: "" }).ok).toBe(false);
    expect(validateActionInput("jira.create_issue", { project: "ENG", summary: "x", labels: ["has space"] }).ok).toBe(false);
    expect(validateActionInput("jira.add_comment", { issue: "ENG-12", body: "LGTM" }).ok).toBe(true);
    expect(validateActionInput("jira.add_comment", { issue: "../../admin", body: "x" }).ok).toBe(false);
    expect(validateActionInput("jira.transition_issue", { issue: "ENG-12", transition: "Done" }).ok).toBe(true);
    expect(validateActionInput("jira.transition_issue", { issue: "ENG-12", transition: "" }).ok).toBe(false);
    expect(validateActionInput("confluence.create_page", { space: "ENG", title: "Notes", body: "Hello" }).ok).toBe(true);
    expect(validateActionInput("confluence.create_page", { space: "~jdoe", title: "Notes", body: "Hello" }).ok).toBe(true);
    expect(validateActionInput("confluence.create_page", { space: "ENG", title: "Notes", body: "x", parentId: "../1" }).ok).toBe(false);
    expect(validateActionInput("confluence.create_page", { space: "ENG/../x", title: "Notes", body: "x" }).ok).toBe(false);
    for (const type of ["jira.create_issue", "jira.add_comment", "jira.transition_issue", "confluence.create_page"]) {
      expect(getAction(type)).toMatchObject({ external: true, requiresApproval: true });
    }
  });

  it("builds ADF and storage payloads that escape user text", () => {
    expect(jiraCreateIssueBody({ project: "eng", summary: "S", description: "Line 1\n\nLine 2", labels: ["a"] })).toEqual({
      fields: {
        project: { key: "ENG" },
        issuetype: { name: "Task" },
        summary: "S",
        description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Line 1" }] }, { type: "paragraph", content: [{ type: "text", text: "Line 2" }] }] },
        labels: ["a"],
      },
    });
    expect(confluenceCreatePageBody("42", { title: "T", body: "<b>hi</b> & bye", parentId: "7" })).toEqual({
      spaceId: "42",
      status: "current",
      title: "T",
      parentId: "7",
      body: { representation: "storage", value: "<p>&lt;b&gt;hi&lt;/b&gt; &amp; bye</p>" },
    });
  });

  it("finds transitions by id, name or target status", () => {
    const ts = [{ id: "11", name: "Start progress", to: { name: "In Progress" } }, { id: "31", name: "Done", to: { name: "Done" } }];
    expect(pickTransition(ts, "31")?.name).toBe("Done");
    expect(pickTransition(ts, "start PROGRESS")?.id).toBe("11");
    expect(pickTransition(ts, "in progress")?.id).toBe("11");
    expect(pickTransition(ts, "Closed")).toBeNull();
  });

  it("summaries say what will happen", () => {
    expect(getAction("jira.create_issue")!.summarize({ project: "eng", issueType: "Bug", summary: "Login fails" })).toBe("Create a Jira Bug in ENG: “Login fails”");
    expect(getAction("jira.transition_issue")!.summarize({ issue: "eng-1", transition: "Done" })).toBe("Move Jira issue ENG-1 to “Done”");
    expect(getAction("confluence.create_page")!.summarize({ space: "ENG", title: "Retro", body: "x" })).toBe("Create a Confluence page in ENG: “Retro”");
  });
});

describeDb("Atlassian actions (mocked HTTP)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let actor: ActionActor;
  let other: ActionActor;
  const requests: Array<{ method: string; url: string; body: unknown }> = [];

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method: init?.method ?? "GET", url, body });
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/rest/api/3/issue") && init?.method === "POST") return ok({ id: "10001", key: "ENG-7" }, 201);
    if (url.includes("/rest/api/3/issue/ENG-7/comment")) return ok({ id: "555" }, 201);
    if (url.includes("/rest/api/3/issue/ENG-7/transitions") && init?.method === "POST") return new Response(null, { status: 204 });
    if (url.includes("/rest/api/3/issue/ENG-7/transitions")) return ok({ transitions: [{ id: "31", name: "Done", to: { name: "Done" } }] });
    if (url.includes("/rest/api/3/issue/NOPE-1/comment")) return ok({ errorMessages: ["Issue does not exist or you do not have permission to see it."] }, 404);
    if (url.includes("/wiki/api/v2/spaces")) return ok({ results: [{ id: "98", key: "ENG" }] });
    if (url.endsWith("/wiki/api/v2/pages")) return ok({ id: "777", title: body.title, _links: { webui: "/spaces/ENG/pages/777", base: "https://acme.atlassian.net/wiki" } });
    return ok({ message: "unexpected" }, 500);
  }) as typeof fetch;

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `Atl ${tag}`, slug: `atl-${tag}` } })).id;
    const u = await prisma.user.create({ data: { workspaceId: ws, email: `atl-${tag}@example.test`, role: "member" } });
    const o = await prisma.user.create({ data: { workspaceId: ws, email: `atl-o-${tag}@example.test`, role: "member" } });
    actor = { id: u.id, workspaceId: ws, email: u.email, name: null, roleId: null, workspaceRole: null };
    other = { id: o.id, workspaceId: ws, email: o.email, name: null, roleId: null, workspaceRole: null };
    const common = { workspaceId: ws, userId: u.id, status: "synced", accessToken: encrypt("tok"), refreshToken: encrypt("r"), tokenExpiry: new Date(Date.now() + 3600_000) };
    await prisma.source.create({ data: { ...common, type: "jira", name: "acme", config: { cloudId: "c1", siteUrl: "https://acme.atlassian.net", scope: "read:jira-work write:jira-work offline_access" } } });
    await prisma.source.create({ data: { ...common, type: "confluence", name: "acme", config: { cloudId: "c1", siteUrl: "https://acme.atlassian.net", scope: "read:page:confluence write:page:confluence" } } });
    // The other member's Jira connection was made before write scopes existed.
    await prisma.source.create({ data: { ...common, userId: o.id, type: "jira", name: "acme", config: { cloudId: "c1", siteUrl: "https://acme.atlassian.net", scope: "read:jira-work" } } });
  });
  afterAll(async () => {
    await prisma.source.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.deleteMany({ where: { id: ws } });
  });

  const ctx = (a: ActionActor) => ({ workspaceId: ws, actor: a, fetch: fetchImpl });

  it("creates an issue, comments and transitions as the actor", async () => {
    const created = await getAction("jira.create_issue")!.run(ctx(actor), { project: "ENG", issueType: "Bug", summary: "Broken", description: "Steps" });
    expect(created).toEqual({ issueId: "10001", key: "ENG-7", url: "https://acme.atlassian.net/browse/ENG-7" });
    const post = requests.find(r => r.url.endsWith("/rest/api/3/issue"))!;
    expect(post.url).toBe("https://api.atlassian.com/ex/jira/c1/rest/api/3/issue");
    expect(post.body).toMatchObject({ fields: { project: { key: "ENG" }, issuetype: { name: "Bug" }, summary: "Broken" } });

    const comment = await getAction("jira.add_comment")!.run(ctx(actor), { issue: "eng-7", body: "On it" });
    expect(comment).toEqual({ commentId: "555", issue: "ENG-7", url: "https://acme.atlassian.net/browse/ENG-7?focusedCommentId=555" });

    const moved = await getAction("jira.transition_issue")!.run(ctx(actor), { issue: "ENG-7", transition: "done", comment: "Fixed" });
    expect(moved).toMatchObject({ issue: "ENG-7", transition: "Done", status: "Done", commentId: "555" });
    expect(requests.find(r => r.method === "POST" && r.url.endsWith("/transitions"))!.body).toEqual({ transition: { id: "31" } });
  });

  it("rejects unknown transitions and maps Jira refusals to permanent errors", async () => {
    await expect(getAction("jira.transition_issue")!.run(ctx(actor), { issue: "ENG-7", transition: "Closed" })).rejects.toThrow(/can't move to “Closed”.*Available: Done/);
    await expect(getAction("jira.add_comment")!.run(ctx(actor), { issue: "NOPE-1", body: "x" })).rejects.toBeInstanceOf(PermanentActionError);
  });

  it("creates a Confluence page in the space", async () => {
    const page = await getAction("confluence.create_page")!.run(ctx(actor), { space: "ENG", title: "Retro", body: "Went well" });
    expect(page).toEqual({ pageId: "777", title: "Retro", url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/777" });
    expect(requests.find(r => r.url.endsWith("/wiki/api/v2/pages"))!.body).toMatchObject({ spaceId: "98", title: "Retro", body: { representation: "storage", value: "<p>Went well</p>" } });
  });

  it("needs the actor's own connection with the write scope", async () => {
    expect(await getAction("jira.create_issue")!.availability!(ws, actor.id)).toEqual({ available: true });
    expect(await getAction("jira.create_issue")!.availability!(ws, other.id)).toMatchObject({ available: false, reason: expect.stringContaining("Reconnect Jira") });
    expect(await getAction("confluence.create_page")!.availability!(ws, other.id)).toMatchObject({ available: false, reason: expect.stringContaining("Connect Confluence") });
    await expect(getAction("jira.create_issue")!.run(ctx(other), { project: "ENG", summary: "x" })).rejects.toThrow(/write:jira-work/);
    await expect(getAction("jira.create_issue")!.run(ctx(actor), { project: "ENG", summary: "x", site: "other.atlassian.net" })).rejects.toThrow(/no Jira connection for the site/);
  });
});

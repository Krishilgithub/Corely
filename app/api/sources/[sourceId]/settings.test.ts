/**
 * Wave 4 source settings against the test database:
 *  - "Learn from this source" (Source.config.memoryExtraction) through POST /config: who may switch it,
 *    the stored key, the audit rows;
 *  - SharePoint sites (siteIds) and Google calendars (calendarIds) only on their own source types;
 *  - Asana projects, Jira projects and Confluence spaces as project-link scopes (GET /scopes lists
 *    them, project matching finds their documents);
 *  - Microsoft group members written to external_group_members.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { POST: saveConfig } = await import("./config/route");
const { GET: listScopes } = await import("./scopes/route");
const { refreshProjectTags } = await import("@/lib/project-matching");
const { saveMicrosoftGroupMembers } = await import("@/modules/sources/connectors/microsoft-acl");

const req = (body: unknown) =>
  new NextRequest("http://test/x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const sid = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) });

describeDb("source settings: learning, pickers, project scopes (DB)", () => {
  let fx: AccessFixture;
  const created: Record<string, string> = {};
  const inline = process.env.JOBS_RUN_INLINE;

  const makeSource = async (key: string, type: string, config: Record<string, unknown> = {}) => {
    const s = await prisma.source.create({
      data: { workspaceId: fx.workspace.id, userId: fx.users.admin.id, type, name: `${key} source`, status: "synced", config: { permissions: "everyone", ...config } },
    });
    created[key] = s.id;
    return s;
  };
  const doc = (sourceId: string, externalId: string, fileType: string, title: string, metadata: Record<string, unknown>) =>
    prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId, externalId, title, fileType, rawContent: "text", metadata: { provider: "x", scopes: [], ...metadata } },
    });

  beforeAll(async () => {
    process.env.JOBS_RUN_INLINE = "false";
    fx = await createAccessFixture();
    await makeSource("onedrive", "microsoft_onedrive");
    await makeSource("calendar", "google_calendar");
    const jira = await makeSource("jira", "jira");
    const asana = await makeSource("asana", "asana");
    const confluence = await makeSource("confluence", "confluence");

    await doc(jira.id, "jira:project:100", "jira_project", "Jira project: Atlas (ATL)", { projectId: "100", projectKey: "ATL" });
    await doc(jira.id, "jira:issue:1", "jira_issue", "ATL-1: Login", { projectId: "100", projectKey: "ATL" });
    await doc(jira.id, "jira:issue:2", "jira_issue", "OPS-1: Pager", { projectId: "200", projectKey: "OPS" });
    await doc(asana.id, "asana:project:g1", "asana_project", "Project: Launch", { projectGids: ["g1"] });
    await doc(asana.id, "asana:task:t1", "asana_task", "Write copy", { projectGids: ["g1", "g2"] });
    await doc(asana.id, "asana:task:t2", "asana_task", "Other", { projectGids: ["g2"] });
    // Spaces: one numeric id (older API shape), compared as text.
    await doc(confluence.id, "conf:space:7", "confluence_space", "Confluence space: Engineering (ENG)", { spaceId: 7, spaceKey: "ENG" });
    await doc(confluence.id, "conf:page:1", "confluence_page", "Runbook", { spaceId: "7", spaceKey: "ENG" });
  });
  afterAll(async () => {
    process.env.JOBS_RUN_INLINE = inline;
    if (fx) {
      await prisma.externalGroupMember.deleteMany({ where: { workspaceId: fx.workspace.id } });
      await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
      await prisma.project.deleteMany({ where: { workspaceId: fx.workspace.id } });
      await prisma.auditLog.deleteMany({ where: { workspaceId: fx.workspace.id } }).catch(() => undefined);
    }
    await fx?.cleanup();
  });

  it("the source's manager can pause and resume learning; it writes memoryExtraction and audits it", async () => {
    actAs(fx.users.admin);
    const off = await saveConfig(req({ memoryExtraction: "off" }), sid(fx.sources.adminSlack.id));
    expect(off.status).toBe(200);
    expect((await off.json()).data.config.memoryExtraction).toBe("off");
    let row = await prisma.source.findUnique({ where: { id: fx.sources.adminSlack.id } });
    expect((row!.config as Record<string, unknown>).memoryExtraction).toBe("off");
    // Visibility is untouched by a learning-only save.
    expect((row!.config as Record<string, unknown>).permissions).toBeUndefined();

    const audits = await prisma.auditLog.findMany({ where: { workspaceId: fx.workspace.id, targetId: fx.sources.adminSlack.id, action: "memory.extraction_stop" } });
    expect(audits).toHaveLength(1);

    const on = await saveConfig(req({ memoryExtraction: "on" }), sid(fx.sources.adminSlack.id));
    expect(on.status).toBe(200);
    row = await prisma.source.findUnique({ where: { id: fx.sources.adminSlack.id } });
    expect((row!.config as Record<string, unknown>).memoryExtraction).toBeUndefined();
    expect(await prisma.auditLog.count({ where: { workspaceId: fx.workspace.id, targetId: fx.sources.adminSlack.id, action: "memory.extraction_resume" } })).toBe(1);
  });

  it("someone who can't manage the source can't switch learning", async () => {
    actAs(fx.users.dev); // sources:write, but the Slack source is the admin's
    const res = await saveConfig(req({ memoryExtraction: "off" }), sid(fx.sources.adminSlack.id));
    expect(res.status).toBe(403);
    actAs(fx.users.viewer); // no sources:write
    expect((await saveConfig(req({ memoryExtraction: "off" }), sid(fx.sources.adminSlack.id))).status).toBe(403);
    const row = await prisma.source.findUnique({ where: { id: fx.sources.adminSlack.id } });
    expect((row!.config as Record<string, unknown>).memoryExtraction).toBeUndefined();
  });

  it("the source's manager can change the sync schedule; it moves nextSyncAt and audits it", async () => {
    actAs(fx.users.admin);
    const id = fx.sources.adminSlack.id;
    const lastSyncedAt = new Date(Date.now() - 10 * 60_000);
    await prisma.source.update({ where: { id }, data: { lastSyncedAt, scheduleEnabled: true, syncIntervalMinutes: 60 } });

    const daily = await saveConfig(req({ schedule: { enabled: true, intervalMinutes: 1440 } }), sid(id));
    expect(daily.status).toBe(200);
    let row = await prisma.source.findUnique({ where: { id } });
    expect(row!.syncIntervalMinutes).toBe(1440);
    expect(row!.nextSyncAt!.getTime()).toBe(lastSyncedAt.getTime() + 1440 * 60_000);
    // A schedule-only save leaves visibility alone and queues no sync.
    expect((await daily.json()).data.syncQueued).toBe(false);
    expect((row!.config as Record<string, unknown>).permissions).toBeUndefined();

    const off = await saveConfig(req({ schedule: { enabled: false, intervalMinutes: 1440 } }), sid(id));
    expect(off.status).toBe(200);
    row = await prisma.source.findUnique({ where: { id } });
    expect(row!.scheduleEnabled).toBe(false);
    expect(row!.nextSyncAt).toBeNull();
    const audits = await prisma.auditLog.findMany({ where: { workspaceId: fx.workspace.id, targetId: id, action: "source.update" } });
    expect(audits.some((a) => (a.details ?? "").includes('"schedule":"off"'))).toBe(true);

    // Only the listed intervals are accepted.
    expect((await saveConfig(req({ schedule: { enabled: true, intervalMinutes: 1 } }), sid(id))).status).toBe(400);
    await prisma.source.update({ where: { id }, data: { scheduleEnabled: true, syncIntervalMinutes: 60, nextSyncAt: null } });
  });

  it("someone who can't manage the source can't change its schedule", async () => {
    actAs(fx.users.dev);
    const res = await saveConfig(req({ schedule: { enabled: false, intervalMinutes: 60 } }), sid(fx.sources.adminSlack.id));
    expect(res.status).toBe(403);
    const row = await prisma.source.findUnique({ where: { id: fx.sources.adminSlack.id } });
    expect(row!.scheduleEnabled).toBe(true);
  });

  it("saves SharePoint sites and Google calendars only on their own source types, and queues a sync", async () => {
    actAs(fx.users.admin);
    const sites = await saveConfig(req({ siteIds: ["contoso.sharepoint.com,1,2"], siteNames: ["Marketing"] }), sid(created.onedrive));
    expect(sites.status).toBe(200);
    expect((await sites.json()).data.syncQueued).toBe(true);
    let row = await prisma.source.findUnique({ where: { id: created.onedrive } });
    expect(row!.config).toMatchObject({ siteIds: ["contoso.sharepoint.com,1,2"], siteNames: ["Marketing"] });

    // Empty = back to the default (followed sites); the keys go.
    await saveConfig(req({ siteIds: [] }), sid(created.onedrive));
    row = await prisma.source.findUnique({ where: { id: created.onedrive } });
    expect((row!.config as Record<string, unknown>).siteIds).toBeUndefined();

    const cals = await saveConfig(req({ calendarIds: ["primary", "team@group.calendar.google.com"], calendarNames: ["Me", "Team"] }), sid(created.calendar));
    expect(cals.status).toBe(200);
    row = await prisma.source.findUnique({ where: { id: created.calendar } });
    expect(row!.config).toMatchObject({ calendarIds: ["primary", "team@group.calendar.google.com"] });

    expect((await saveConfig(req({ siteIds: ["x"] }), sid(created.calendar))).status).toBe(400);
    expect((await saveConfig(req({ calendarIds: ["x"] }), sid(created.onedrive))).status).toBe(400);
  });

  it("lists Jira projects, Asana projects and Confluence spaces as linkable scopes", async () => {
    actAs(fx.users.admin);
    const scopes = async (id: string) => (await (await listScopes(new Request("http://test/x"), sid(id))).json()).data.scopes as Array<Record<string, unknown>>;
    expect(await scopes(created.jira)).toEqual(
      expect.arrayContaining([
        { type: "jira_project", id: "100", name: "Atlas (ATL)", documents: 2 },
        { type: "jira_project", id: "200", name: "Project 200", documents: 1 },
      ])
    );
    expect(await scopes(created.asana)).toEqual(
      expect.arrayContaining([
        { type: "asana_project", id: "g1", name: "Launch", documents: 2 },
        { type: "asana_project", id: "g2", name: "Project g2", documents: 2 },
      ])
    );
    expect(await scopes(created.confluence)).toEqual(expect.arrayContaining([{ type: "confluence_space", id: "7", name: "Engineering (ENG)", documents: 2 }]));
  });

  it("a project linked to a Jira project, Asana project or Confluence space gets exactly their documents", async () => {
    const project = await prisma.project.create({ data: { workspaceId: fx.workspace.id, name: "Zq", status: "planning" } });
    await prisma.projectSourceLink.createMany({
      data: [
        { projectId: project.id, sourceId: created.jira, scopeType: "jira_project", scopeId: "100", scopeName: "Atlas" },
        { projectId: project.id, sourceId: created.asana, scopeType: "asana_project", scopeId: "g1", scopeName: "Launch" },
        { projectId: project.id, sourceId: created.confluence, scopeType: "confluence_space", scopeId: "7", scopeName: "Engineering" },
      ],
    });
    const result = await refreshProjectTags(project.id);
    expect(result.linked).toBe(6);
    const titles = (
      await prisma.documentProject.findMany({ where: { projectId: project.id, method: "linked" }, include: { document: { select: { externalId: true } } } })
    )
      .map((r) => r.document.externalId)
      .sort();
    expect(titles).toEqual(["asana:project:g1", "asana:task:t1", "conf:page:1", "conf:space:7", "jira:issue:1", "jira:project:100"]);
  });

  it("stores Microsoft group members, replacing the group's previous members", async () => {
    const ws = fx.workspace.id;
    await saveMicrosoftGroupMembers(ws, "grp-w4", [
      { type: "external_user", id: "entra-1", provider: "microsoft" },
      { type: "email", id: "ana@contoso.test" },
      { type: "external_user", id: "entra-2", provider: "microsoft" },
    ]);
    await saveMicrosoftGroupMembers(ws, "grp-w4", [{ type: "external_user", id: "entra-2", provider: "microsoft" }]);
    const rows = await prisma.externalGroupMember.findMany({ where: { workspaceId: ws, provider: "microsoft", groupId: "grp-w4" } });
    expect(rows.map((r) => [r.memberId, r.memberType])).toEqual([["entra-2", "external_user"]]);
  });
});

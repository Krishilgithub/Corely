/** Outlook, OneDrive/SharePoint, Outlook Calendar and Teams connectors against a fake Graph (mocked fetch). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./microsoft-test-harness")).fakeDb.prisma }));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/lib/jobs/queue", () => ({ enqueue: vi.fn(async () => ({ id: "job" })), RescheduleJobError: class extends Error {} }));
vi.mock("@/modules/sources/pipeline", () => ({
  upsertDocument: vi.fn(async () => ({ documentId: "d", status: "added" })),
  deleteDocuments: vi.fn(async (i: { externalIds: string[] }) => i.externalIds.length),
  purgeUnseen: vi.fn(async () => 0),
}));

import { deleteDocuments, purgeUnseen, upsertDocument } from "@/modules/sources/pipeline";
import { createFetchRouter, fakeDb, json, msSource, resetFakeDb } from "./microsoft-test-harness";
import { syncMicrosoftOutlook, buildConversationDocument, cleanSubject } from "./microsoft-outlook";
import { syncMicrosoftOnedrive, folderPath } from "./microsoft-onedrive";
import { syncMicrosoftCalendar, graphTime } from "./microsoft-calendar";
import { buildChatDayDocument, buildThreadDocument, parseTeamsResource, syncMicrosoftTeams } from "./microsoft-teams";
import { MicrosoftAdminConsentError } from "./microsoft-graph";

const ctx = { runId: "run-1", trigger: "schedule" as const };
const upsert = vi.mocked(upsertDocument);
const del = vi.mocked(deleteDocuments);
const purge = vi.mocked(purgeUnseen);
const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();
const upserted = (id: string) => upsert.mock.calls.map(c => c[0]).find(i => i.externalId === id);

let router: ReturnType<typeof createFetchRouter>;

beforeEach(() => {
  resetFakeDb();
  vi.clearAllMocks();
  process.env.MICROSOFT_CLIENT_ID = "cid";
  process.env.MICROSOFT_CLIENT_SECRET = "secret";
  process.env.MICROSOFT_GRAPH_NOTIFICATIONS = "false";
  router = createFetchRouter();
  vi.stubGlobal("fetch", router.fetch);
  router.on("GET", "/me?$select", { id: "me-oid", mail: "Owner@Contoso.test", userPrincipalName: "owner@contoso.test" });
});

afterEach(() => vi.unstubAllGlobals());

// ── Outlook ──────────────────────────────────────────────────────────────────

describe("Outlook mail", () => {
  const msg = (id: string, conversationId: string, extra: Record<string, unknown> = {}) => ({
    id,
    conversationId,
    subject: "RE: Atlas launch",
    from: { emailAddress: { name: "Ana", address: "ana@contoso.test" } },
    toRecipients: [{ emailAddress: { address: "owner@contoso.test" } }],
    receivedDateTime: iso(-1),
    uniqueBody: { contentType: "text", content: `Message ${id} about the Atlas launch plan.` },
    webLink: `https://outlook.office.com/mail/${id}`,
    parentFolderId: "inbox",
    ...extra,
  });

  function outlookRoutes() {
    router
      .on("POST", "/$batch", { responses: [{ id: "deleteditems", status: 200, body: { id: "trash" } }, { id: "drafts", status: 200, body: { id: "drafts-id" } }, { id: "outbox", status: 404 }] })
      .on("GET", "/me/mailFolders?", { value: [{ id: "inbox", displayName: "Inbox", childFolderCount: 0 }, { id: "trash", displayName: "Deleted Items" }] });
  }

  it("full sync pages the folder delta, indexes each conversation privately and purges", async () => {
    fakeDb.state.source = msSource("microsoft_outlook");
    outlookRoutes();
    router
      .on("GET", /\/me\/mailFolders\/inbox\/messages\/delta\?\$select=.*receivedDateTime%20ge%20/, {
        value: [{ id: "m1", conversationId: "c1" }, { id: "m2", conversationId: "c2" }],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=p2",
      })
      .on("GET", "/me/mailFolders/inbox/messages/delta?$skiptoken=p2", { value: [{ id: "m3", conversationId: "c1", isDraft: false }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=D1" })
      .on("GET", /conversationId%20eq%20'c1'/, { value: [msg("m1", "c1"), msg("m3", "c1", { receivedDateTime: iso(-0.5) })] })
      .on("GET", /conversationId%20eq%20'c2'/, { value: [msg("m2", "c2", { parentFolderId: "trash" })] });

    expect(await syncMicrosoftOutlook("src-ms", ctx)).toEqual({});
    expect(upsert).toHaveBeenCalledTimes(1);
    const doc = upserted("conv:c1")!;
    expect(doc.title).toBe("Atlas launch");
    expect(doc.content).toContain("Message m1");
    expect(doc.content).toContain("Message m3");
    expect(doc.access).toEqual({ mode: "restricted", principals: [{ type: "external_user", id: "me-oid", provider: "microsoft" }, { type: "email", id: "owner@contoso.test" }] });
    expect(doc.metadata).toMatchObject({ message_ids: ["m1", "m3"] });
    expect(purge).toHaveBeenCalledTimes(1);
    expect((fakeDb.state.source!.syncCursor as { folders: Record<string, string> }).folders.inbox).toContain("deltatoken=D1");
  });

  it("incremental sync re-reads conversations of removed messages and deletes empty ones with their attachments", async () => {
    fakeDb.state.source = msSource("microsoft_outlook", {
      syncCursor: { folders: { inbox: "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=D1" }, lookbackDays: 180, fullSyncedAt: new Date().toISOString() },
    });
    fakeDb.state.docs.set("conv:c1", { externalId: "conv:c1", metadata: { conversation_id: "c1", message_ids: ["m1"] }, indexStatus: "indexed" });
    fakeDb.state.docs.set("conv:c1/att/abc", { externalId: "conv:c1/att/abc", indexStatus: "indexed" });
    outlookRoutes();
    router
      .on("GET", "/me/mailFolders/inbox/messages/delta?$deltatoken=D1", {
        value: [{ id: "m1", "@removed": { reason: "deleted" } }, { id: "m9", conversationId: "c9" }],
        "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=D2",
      })
      .on("GET", /conversationId%20eq%20'c1'/, { value: [] })
      .on("GET", /conversationId%20eq%20'c9'/, { value: [msg("m9", "c9", { subject: "Budget" })] });

    await syncMicrosoftOutlook("src-ms", ctx);
    expect(upserted("conv:c9")?.title).toBe("Budget");
    expect(del).toHaveBeenCalledWith(expect.objectContaining({ externalIds: expect.arrayContaining(["conv:c1", "conv:c1/att/abc"]) }));
    expect(purge).not.toHaveBeenCalled();
    expect((fakeDb.state.source!.syncCursor as { folders: Record<string, string> }).folders.inbox).toContain("D2");
  });

  it("falls back to a full sync when the delta token expired", async () => {
    fakeDb.state.source = msSource("microsoft_outlook", {
      syncCursor: { folders: { inbox: "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=OLD" }, lookbackDays: 180, fullSyncedAt: new Date().toISOString() },
    });
    outlookRoutes();
    router
      .on("GET", "/me/mailFolders/inbox/messages/delta?$deltatoken=OLD", () => json({ error: { code: "SyncStateNotFound", message: "gone" } }, 410))
      .on("GET", /\/me\/mailFolders\/inbox\/messages\/delta\?\$select/, { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/x?$deltatoken=NEW" });
    await syncMicrosoftOutlook("src-ms", ctx);
    expect(purge).toHaveBeenCalledTimes(1);
  });

  it("builds conversation documents", () => {
    expect(cleanSubject("RE: FW: Re: Plan")).toBe("Plan");
    const doc = buildConversationDocument("c", [{ id: "a", subject: "Hi", body: { contentType: "html", content: "<p>Hello <b>team</b></p>" }, receivedDateTime: "2026-01-01T00:00:00Z" }], "me@x.test");
    expect(doc.content).toContain("Hello team");
  });
});

// ── OneDrive & SharePoint ────────────────────────────────────────────────────

describe("OneDrive & SharePoint", () => {
  const file = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `${id}.md`,
    size: 20,
    cTag: `ctag-${id}`,
    webUrl: `https://contoso-my.sharepoint.com/${id}`,
    lastModifiedDateTime: iso(-2),
    file: { mimeType: "text/markdown" },
    parentReference: { id: "folder-1", path: "/drive/root:/Projects/Atlas" },
    ...extra,
  });

  function driveRoutes() {
    router
      .on("GET", "/me/drive?", { id: "d1", name: "OneDrive" })
      .on("GET", "/me/followedSites", { value: [{ id: "site-1", displayName: "Atlas" }] })
      .on("GET", "/sites/site-1/drives", { value: [{ id: "lib-1", name: "Documents", driveType: "documentLibrary" }] })
      .on("POST", "/$batch", (c: { body: { requests: Array<{ id: string }> } }) =>
        json({ responses: c.body.requests.map(r => ({ id: r.id, status: 200, body: { value: r.id === "a" ? [{ grantedToV2: { user: { id: "ana-oid", email: "ana@contoso.test" } } }] : [{ link: { scope: "anonymous" } }] } })) })
      )
      .on("GET", /\/drives\/(d1|lib-1)\/items\/\w+\/content/, (c: { url: string }) => new Response(null, { status: 302, headers: { location: `https://files.test/${c.url.split("/items/")[1].split("/")[0]}` } }))
      .on("GET", "https://files.test/", (c: { url: string }) => new Response(`# Notes for ${c.url.split("/").pop()}\nAtlas planning details.`));
  }

  it("full sync walks every drive's delta, maps permissions and purges", async () => {
    fakeDb.state.source = msSource("microsoft_onedrive");
    driveRoutes();
    router
      .on("GET", "/drives/d1/root/delta", { value: [{ id: "root", root: {}, folder: {} }, { id: "f", folder: {}, name: "Projects" }, file("a"), file("img", { name: "x.png", file: { mimeType: "image/png" } })], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=T1" })
      .on("GET", "/drives/lib-1/root/delta", { value: [file("b")], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/lib-1/root/delta?token=T2" });

    await syncMicrosoftOnedrive("src-ms", ctx);
    expect(upsert.mock.calls.map(c => c[0].externalId).sort()).toEqual(["d1:a", "lib-1:b"]);
    expect(upserted("d1:a")!.access).toEqual({
      mode: "restricted",
      principals: expect.arrayContaining([{ type: "external_user", id: "ana-oid", provider: "microsoft" }, { type: "email", id: "ana@contoso.test" }, { type: "external_user", id: "me-oid", provider: "microsoft" }]),
    });
    expect(upserted("lib-1:b")!.access).toEqual({ mode: "public" });
    expect(upserted("d1:a")!.metadata).toMatchObject({ folder_path: "Projects/Atlas", ctag: "ctag-a" });
    expect(router.calls.find(c => c.url.startsWith("https://files.test/"))!.headers.authorization).toBeUndefined();
    expect(purge).toHaveBeenCalledTimes(1);
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ drivesKey: "d1,lib-1", drives: { d1: expect.stringContaining("T1"), "lib-1": expect.stringContaining("T2") } });
  });

  it("incremental sync deletes removed items and does not re-download unchanged files", async () => {
    fakeDb.state.source = msSource("microsoft_onedrive", {
      syncCursor: {
        drives: { d1: "https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=T1", "lib-1": "https://graph.microsoft.com/v1.0/drives/lib-1/root/delta?token=T2" },
        drivesKey: "d1,lib-1",
        fullSyncedAt: new Date().toISOString(),
      },
    });
    fakeDb.state.docs.set("d1:c", { externalId: "d1:c", rawContent: "stored text", indexStatus: "indexed", metadata: { ctag: "ctag-c" } });
    driveRoutes();
    router
      .on("GET", "/drives/d1/root/delta?token=T1", { value: [{ id: "a", deleted: { state: "deleted" } }, file("c")], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=T3" })
      .on("GET", "/drives/lib-1/root/delta?token=T2", { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/lib-1/root/delta?token=T4" });

    await syncMicrosoftOnedrive("src-ms", ctx);
    expect(upserted("d1:c")!.content).toBe("stored text");
    expect(router.calls.some(c => c.url.includes("/items/c/content"))).toBe(false);
    expect(del).toHaveBeenCalledWith(expect.objectContaining({ externalIds: ["d1:a"] }));
    expect(purge).not.toHaveBeenCalled();
  });

  it("reads folder paths", () => {
    expect(folderPath({ id: "x", parentReference: { path: "/drives/b!x/root:/Shared%20Docs/Q1" } })).toBe("Shared Docs/Q1");
    expect(folderPath({ id: "x", parentReference: { path: "/drive/root:" } })).toBeNull();
  });
});

// ── Outlook Calendar ─────────────────────────────────────────────────────────

describe("Outlook Calendar", () => {
  it("indexes events from calendarView delta, restricted to attendees; cancelled and removed ones are dropped", async () => {
    fakeDb.state.source = msSource("microsoft_calendar");
    const event = {
      id: "e1",
      subject: "Atlas sync",
      start: { dateTime: iso(1).replace("Z", "").slice(0, 19) + ".0000000", timeZone: "UTC" },
      end: { dateTime: iso(1.05).replace("Z", "").slice(0, 19) + ".0000000", timeZone: "UTC" },
      organizer: { emailAddress: { name: "Lead", address: "Lead@Contoso.test" } },
      attendees: [{ type: "required", emailAddress: { address: "ana@contoso.test" }, status: { response: "accepted" } }, { type: "resource", emailAddress: { name: "Room 1", address: "room1@contoso.test" } }],
      onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/abc" },
      body: { contentType: "text", content: "Agenda: budget" },
      webLink: "https://outlook.office.com/calendar/item/e1",
      lastModifiedDateTime: iso(-1),
    };
    router.on("GET", /\/me\/calendarView\/delta\?startDateTime=/, {
      value: [event, { ...event, id: "e2", isCancelled: true }, { id: "e3", "@removed": { reason: "deleted" } }],
      "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=C1",
    });
    await syncMicrosoftCalendar("src-ms", ctx);
    expect(upsert).toHaveBeenCalledTimes(1);
    const doc = upserted("event:e1")!;
    expect(doc.content).toContain("Online meeting: https://teams.microsoft.com/l/meetup-join/abc");
    expect(doc.content).toContain("Location: Room 1 <room1@contoso.test>");
    expect(doc.access!.principals).toEqual(
      expect.arrayContaining([{ type: "email", id: "lead@contoso.test" }, { type: "email", id: "ana@contoso.test" }, { type: "external_user", id: "me-oid", provider: "microsoft" }])
    );
    expect(doc.access!.principals).not.toContainEqual({ type: "email", id: "room1@contoso.test" });
    expect(purge).toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ deltaLink: expect.stringContaining("C1") });
    expect(graphTime({ dateTime: "2026-01-02T10:00:00.0000000", timeZone: "UTC" })!.toISOString()).toBe("2026-01-02T10:00:00.000Z");
  });

  it("incremental delta deletes removed events", async () => {
    fakeDb.state.source = msSource("microsoft_calendar", { syncCursor: { deltaLink: "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=C1", fullSyncedAt: new Date().toISOString() } });
    router.on("GET", "/me/calendarView/delta?$deltatoken=C1", { value: [{ id: "e3", "@removed": { reason: "deleted" } }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=C2" });
    await syncMicrosoftCalendar("src-ms", ctx);
    expect(del).toHaveBeenCalledWith(expect.objectContaining({ externalIds: ["event:e3"] }));
    expect(purge).not.toHaveBeenCalled();
  });
});

// ── Teams ────────────────────────────────────────────────────────────────────

describe("Microsoft Teams", () => {
  const ALL_SCOPES = ["team.readbasic.all", "channel.readbasic.all", "channelmessage.read.all", "channelmember.read.all", "teammember.read.all", "chat.read"];
  const m = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
    id,
    messageType: "message",
    createdDateTime: iso(-1),
    lastModifiedDateTime: iso(-1),
    from: { user: { id: `${id}-author`, displayName: `Author ${id}` } },
    body: { contentType: "html", content: `<p>${text}</p>` },
    webUrl: `https://teams.microsoft.com/l/message/${id}`,
    ...extra,
  });
  const C1 = "19:c1@thread.tacv2";
  const P1 = "19:p1@thread.tacv2";
  const enc = encodeURIComponent;

  function chatRoutes(status = 200) {
    router
      .on("GET", "/me/chats?", status === 200 ? { value: [{ id: "chat1", chatType: "oneOnOne", lastUpdatedDateTime: iso(0), members: [{ userId: "me-oid", displayName: "Me" }, { userId: "u3", displayName: "Ana", email: "ana@contoso.test" }] }] } : () => json({ error: { code: "Forbidden" } }, status))
      .on("GET", `/chats/chat1/messages?$top=50&$orderby=createdDateTime desc`, {
        value: [m("x2", "Second day hello", { createdDateTime: iso(-1) }), m("x1", "First day hello", { createdDateTime: iso(-3) }), m("x0", "deleted", { createdDateTime: iso(-3), deletedDateTime: iso(-2) })],
      });
  }

  it("groups channel messages into thread documents, restricts private channels to their members and chats per day", async () => {
    fakeDb.state.source = msSource("microsoft_teams", { config: { email: "owner@contoso.test", scopes: ALL_SCOPES } });
    router
      .on("GET", "/me/joinedTeams", { value: [{ id: "t1", displayName: "Eng" }] })
      .on("GET", "/teams/t1/channels?", { value: [{ id: C1, displayName: "General", membershipType: "standard" }, { id: P1, displayName: "Secret", membershipType: "private" }] })
      .on("GET", "/teams/t1/members", { value: [{ userId: "u1", email: "u1@contoso.test" }] })
      .on("GET", `/teams/t1/channels/${enc(P1)}/members`, { value: [{ userId: "u2", email: "u2@contoso.test" }] })
      .on("GET", `/teams/t1/channels/${enc(C1)}/messages/delta`, {
        value: [m("r1", "Ship Atlas on Friday?"), m("sys", "joined", { messageType: "systemEventMessage" }), m("gone", "x", { deletedDateTime: iso(0) })],
        "@odata.deltaLink": "https://graph.microsoft.com/v1.0/teams/t1/channels/c1/messages/delta?$deltatoken=TD",
      })
      .on("GET", `/teams/t1/channels/${enc(C1)}/messages/r1/replies`, { value: [m("r1a", "Yes, after QA", { createdDateTime: iso(-0.5) })] })
      .on("GET", `/teams/t1/channels/${enc(C1)}/messages/sys/replies`, { value: [] })
      .on("GET", `/teams/t1/channels/${enc(P1)}/messages/delta`, { value: [m("p-root", "Salary bands")], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/teams/t1/channels/p1/messages/delta?$deltatoken=PD" })
      .on("GET", `/teams/t1/channels/${enc(P1)}/messages/p-root/replies`, { value: [] });
    chatRoutes();

    expect(await syncMicrosoftTeams("src-ms", ctx)).toEqual({});
    const thread = upserted(`teams:${C1}:thread:r1`)!;
    expect(thread.chunks!.map(c => c.content.split("\n")[1])).toEqual(["Ship Atlas on Friday?", "Yes, after QA"]);
    expect(thread.chunks![0].content).toMatch(/^Eng › General · thread · Author r1 · /);
    expect(thread.chunks![1].content).toMatch(/· reply · Author r1a ·/);
    expect(thread.access!.principals).toEqual(expect.arrayContaining([{ type: "external_user", id: "u1", provider: "microsoft" }, { type: "email", id: "u1@contoso.test" }]));
    expect(upserted(`teams:${C1}:thread:sys`)).toBeUndefined();
    expect(del).toHaveBeenCalledWith(expect.objectContaining({ externalIds: expect.arrayContaining([`teams:${C1}:thread:gone`, `teams:${C1}:thread:sys`]) }));

    const secret = upserted(`teams:${P1}:thread:p-root`)!;
    expect(secret.access!.principals).toContainEqual({ type: "external_user", id: "u2", provider: "microsoft" });
    expect(secret.access!.principals).not.toContainEqual({ type: "external_user", id: "u1", provider: "microsoft" });

    const days = upsert.mock.calls.map(c => c[0]).filter(i => i.externalId.startsWith("teams:chat:chat1:day:"));
    expect(days).toHaveLength(2);
    expect(days.every(d => d.chunks!.length === 1)).toBe(true);
    expect(days[0].access!.principals).toContainEqual({ type: "email", id: "ana@contoso.test" });
    expect(purge).toHaveBeenCalledTimes(1);
  });

  it("says to ask the Microsoft 365 admin when channel messages are not approved, and still syncs chats", async () => {
    fakeDb.state.source = msSource("microsoft_teams", { config: { scopes: ["chat.read", "team.readbasic.all"] } });
    chatRoutes();
    const result = await syncMicrosoftTeams("src-ms", ctx);
    expect(result).toMatchObject({ status: "partial", error: expect.stringContaining("Ask your Microsoft 365 admin to approve Noviant") });
    expect(router.calls.some(c => c.url.includes("/joinedTeams"))).toBe(false);
    expect(upsert.mock.calls.some(c => c[0].externalId.startsWith("teams:chat:"))).toBe(true);
  });

  it("a 403 on channel messages is reported the same way; failing chats too fails the run", async () => {
    fakeDb.state.source = msSource("microsoft_teams", { config: { scopes: ALL_SCOPES } });
    router
      .on("GET", "/me/joinedTeams", { value: [{ id: "t1", displayName: "Eng" }] })
      .on("GET", "/teams/t1/channels?", { value: [{ id: C1, displayName: "General", membershipType: "standard" }] })
      .on("GET", "/teams/t1/members", () => json({ error: { code: "Forbidden" } }, 403))
      .on("GET", `/teams/t1/channels/${enc(C1)}/messages/delta`, () => json({ error: { code: "Forbidden", message: "Missing scope permissions" } }, 403));
    chatRoutes();
    expect(await syncMicrosoftTeams("src-ms", ctx)).toMatchObject({ status: "partial", error: expect.stringContaining("Ask your Microsoft 365 admin") });
    expect(router.calls.some(c => c.url.includes("/messages/delta"))).toBe(true);

    vi.clearAllMocks();
    router = createFetchRouter();
    vi.stubGlobal("fetch", router.fetch);
    router
      .on("GET", "/me?$select", { id: "me-oid" })
      .on("GET", "/me/joinedTeams", { value: [{ id: "t1", displayName: "Eng" }] })
      .on("GET", "/teams/t1/channels?", { value: [{ id: C1, displayName: "General", membershipType: "standard" }] })
      .on("GET", "/teams/t1/members", () => json({ error: { code: "Forbidden" } }, 403))
      .on("GET", `/teams/t1/channels/${enc(C1)}/messages/delta`, () => json({ error: { code: "Forbidden" } }, 403));
    chatRoutes(403);
    await expect(syncMicrosoftTeams("src-ms", ctx)).rejects.toBeInstanceOf(MicrosoftAdminConsentError);
  });

  it("formats threads and chat days and parses notification resources", () => {
    const ctxC = { teamId: "t", teamName: "T", channelId: "c", channelName: "C", membershipType: "standard" };
    expect(buildThreadDocument(m("r", "", { body: { content: "" } }), [], ctxC)).toBeNull();
    const day = iso(-1).slice(0, 10);
    const doc = buildChatDayDocument(day, [m("a", "one"), m("b", "<b>two</b>"), m("c", "old", { createdDateTime: "2020-01-01T00:00:00Z" })], { chatId: "x", label: "Chat with Ana", chatType: "oneOnOne" });
    expect(doc!.chunks.map(c => c.content.split("\n")[1])).toEqual(["one", "two"]);
    expect(parseTeamsResource("teams('t1')/channels('19:c1@thread.tacv2')/messages('111')/replies('222')")).toEqual({ kind: "channel", teamId: "t1", channelId: "19:c1@thread.tacv2", messageId: "111" });
    expect(parseTeamsResource("chats('19:abc@unq.gbl.spaces')/messages('9')")).toEqual({ kind: "chat", chatId: "19:abc@unq.gbl.spaces", messageId: "9" });
  });
});

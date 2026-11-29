import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { GET: listChats, POST: createChat } = await import("./route");
const session = await import("./[sessionId]/route");
const { GET: exportChat } = await import("./[sessionId]/export/route");
const { POST: feedback } = await import("./[sessionId]/messages/[messageId]/feedback/route");
const { DELETE: deleteLastTurn } = await import("./[sessionId]/messages/last-turn/route");

const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://test${url}`, init);
const sid = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });

describeDb("chat ownership (DB)", () => {
  let fx: AccessFixture;
  let devChat: string;
  let devQuestion: string;
  let devAnswer: string;
  let legacyChat: string;

  beforeAll(async () => {
    fx = await createAccessFixture();
    actAs(fx.users.dev);
    const created = await createChat(req("/api/chats", { method: "POST", body: JSON.stringify({ title: "Dev private chat" }) }));
    devChat = (await created.json()).data.id;
    devQuestion = (await prisma.chatMessage.create({ data: { sessionId: devChat, sender: "user", text: "What is in my inbox?" } })).id;
    devAnswer = (
      await prisma.chatMessage.create({
        data: {
          sessionId: devChat,
          sender: "corely",
          text: "Answer",
          sources: [
            { title: "Salary thread", url: "https://mail.example/1", sourceId: fx.sources.devGmail.id, snippet: "private", documentId: fx.docs.devGmail },
            { title: "Slack note", sourceId: fx.sources.adminSlack.id, snippet: "public" },
          ],
        },
      })
    ).id;
    legacyChat = (await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, title: "Old shared chat" } })).id;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const listIds = async () => {
    const res = await listChats(req("/api/chats"));
    expect(res.status).toBe(200);
    return (await res.json()).data.sessions.map((s: { id: string }) => s.id) as string[];
  };

  it("creates conversations owned by the caller and private by default", async () => {
    const row = await prisma.chatSession.findUniqueOrThrow({ where: { id: devChat } });
    expect(row.userId).toBe(fx.users.dev.id);
    expect(row.visibility).toBe("private");
  });

  it("private conversations are invisible to colleagues: list, read, export, feedback, delete", async () => {
    actAs(fx.users.finance);
    expect(await listIds()).not.toContain(devChat);
    expect((await session.GET(req("/x"), sid(devChat))).status).toBe(404);
    expect((await exportChat(req("/x"), sid(devChat))).status).toBe(404);
    const fb = await feedback(req("/x", { method: "POST", body: JSON.stringify({ feedback: "negative" }) }), {
      params: Promise.resolve({ sessionId: devChat, messageId: devAnswer }),
    });
    expect(fb.status).toBe(404);
    expect((await session.DELETE(req("/x"), sid(devChat))).status).toBe(404);
    expect((await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ title: "pwned" }) }), sid(devChat))).status).toBe(404);
    expect((await deleteLastTurn(req("/x"), sid(devChat))).status).toBe(404);
    expect(await prisma.chatSession.findUnique({ where: { id: devChat } })).not.toBeNull();
  });

  it("ownerless legacy conversations are visible to workspace admins only", async () => {
    actAs(fx.users.finance);
    expect(await listIds()).not.toContain(legacyChat);
    actAs(fx.users.admin);
    expect(await listIds()).toContain(legacyChat);
    expect((await session.GET(req("/x"), sid(legacyChat))).status).toBe(200);
    // Nobody can share an ownerless conversation.
    const share = await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ visibility: "workspace" }) }), sid(legacyChat));
    expect(share.status).toBe(403);
  });

  it("only the owner can share; shared conversations are readable by the workspace", async () => {
    actAs(fx.users.admin);
    const notOwner = await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ visibility: "workspace" }) }), sid(devChat));
    expect(notOwner.status).toBe(404);

    actAs(fx.users.dev);
    const shared = await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ visibility: "workspace" }) }), sid(devChat));
    expect(shared.status).toBe(200);
    expect((await shared.json()).visibility).toBe("workspace");

    actAs(fx.users.finance);
    const list = await (await listChats(req("/api/chats"))).json();
    const row = list.data.sessions.find((s: { id: string }) => s.id === devChat);
    expect(row).toMatchObject({ visibility: "workspace", isOwner: false, canManage: false, canShare: false });

    const read = await session.GET(req("/x"), sid(devChat));
    expect(read.status).toBe(200);
    const body = await read.json();
    const citations = body.messages.find((m: { id: string }) => m.id === devAnswer).sources;
    // The mailbox citation is redacted for a reader who can't open the mailbox.
    expect(citations[0]).toMatchObject({ title: "Restricted source", url: null, documentId: null, restricted: true });
    expect(JSON.stringify(citations[0])).not.toContain("Salary");
    expect(citations[1].snippet).toBe("public");

    const exported = await (await exportChat(req("/x"), sid(devChat))).text();
    expect(exported).not.toContain("Salary thread");

    // Readers can rate answers, but not rename, delete, unshare or rewrite the conversation.
    const fb = await feedback(req("/x", { method: "POST", body: JSON.stringify({ feedback: "positive" }) }), {
      params: Promise.resolve({ sessionId: devChat, messageId: devAnswer }),
    });
    expect(fb.status).toBe(200);
    expect((await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ title: "x" }) }), sid(devChat))).status).toBe(403);
    expect((await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ visibility: "private" }) }), sid(devChat))).status).toBe(403);
    expect((await session.DELETE(req("/x"), sid(devChat))).status).toBe(403);
    expect((await deleteLastTurn(req("/x"), sid(devChat))).status).toBe(404);
  });

  it("the owner still sees their own citations in full", async () => {
    actAs(fx.users.dev);
    const body = await (await session.GET(req("/x"), sid(devChat))).json();
    expect(body).toMatchObject({ isOwner: true, canManage: true, canShare: true });
    const citations = body.messages.find((m: { id: string }) => m.id === devAnswer).sources;
    expect(citations[0].title).toBe("Salary thread");
  });

  it("the owner can unshare, rename and delete", async () => {
    actAs(fx.users.dev);
    const unshare = await session.PATCH(req("/x", { method: "PATCH", body: JSON.stringify({ visibility: "private", title: "Renamed" }) }), sid(devChat));
    expect(unshare.status).toBe(200);
    actAs(fx.users.finance);
    expect(await listIds()).not.toContain(devChat);
    actAs(fx.users.dev);
    expect((await deleteLastTurn(req("/x"), sid(devChat))).status).toBe(200);
    expect(await prisma.chatMessage.findUnique({ where: { id: devQuestion } })).toBeNull();
    expect((await session.DELETE(req("/x"), sid(devChat))).status).toBe(200);
    expect(await prisma.chatSession.findUnique({ where: { id: devChat } })).toBeNull();
  });
});

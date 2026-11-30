/**
 * Chat history hides citations of documents the reader can't open: per-source visibility AND
 * per-document ACLs (a restricted file inside a source everyone can read).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { citedDocumentIds, redactCitations } from "./redact";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const session = await import("./[sessionId]/route");
const { GET: exportChat } = await import("./[sessionId]/export/route");

const req = (url: string) => new NextRequest(`http://test${url}`);
const sid = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });

describe("redactCitations", () => {
  const visible = new Set(["s1"]);
  const cite = { title: "Board deck", url: "https://x/1", sourceId: "s1", documentId: "d1", snippet: "secret", type: "knowledge", confidenceScore: 90 };

  it("keeps a citation only when both the source and the document are readable", () => {
    expect(redactCitations([cite], visible, true, new Set(["d1"]))).toEqual([cite]);
    const [hidden] = redactCitations([cite], visible, true, new Set()) as Array<Record<string, unknown>>;
    expect(hidden).toMatchObject({ title: "Restricted source", url: null, documentId: null, sourceId: null, restricted: true, confidenceScore: 90 });
    expect(JSON.stringify(hidden)).not.toContain("Board deck");
    // Without a document set only the source rule applies (older callers).
    expect(redactCitations([cite], visible, false)).toEqual([cite]);
    expect((redactCitations([cite], new Set(), true, new Set(["d1"])) as Array<{ restricted?: boolean }>)[0].restricted).toBe(true);
  });

  it("collects the cited document ids once", () => {
    expect(citedDocumentIds([{ sources: [cite, { ...cite }] }, { sources: null }, { sources: [{ title: "old" }] }])).toEqual(["d1"]);
  });
});

describeDb("chat history: document ACLs on citations (DB)", () => {
  let fx: AccessFixture;
  let chat: string;
  let restrictedDoc: string;

  beforeAll(async () => {
    fx = await createAccessFixture();
    // A file in the everyone-visible Slack source that only the developer may open.
    restrictedDoc = (
      await prisma.document.create({
        data: {
          workspaceId: fx.workspace.id,
          sourceId: fx.sources.adminSlack.id,
          externalId: "restricted-file",
          title: "Layoff plan",
          rawContent: "x",
          aclMode: "restricted",
          access: { create: [{ principalType: "email", principalId: fx.users.dev.email.toLowerCase() }] },
        },
      })
    ).id;
    chat = (await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, userId: fx.users.dev.id, title: "Shared", visibility: "workspace" } })).id;
    await prisma.chatMessage.create({
      data: {
        sessionId: chat,
        sender: "corely",
        text: "Answer",
        sources: [
          { title: "Layoff plan", url: "https://files.slack.com/1", sourceId: fx.sources.adminSlack.id, documentId: restrictedDoc, snippet: "names" },
          { title: "Public channel", sourceId: fx.sources.adminSlack.id, documentId: fx.docs.adminSlack, snippet: "hello" },
        ],
      },
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const citations = async () => {
    const res = await session.GET(req("/x"), sid(chat));
    expect(res.status).toBe(200);
    return (await res.json()).messages[0].sources as Array<Record<string, unknown>>;
  };

  it("a colleague sees the readable citation and a redacted placeholder for the restricted file", async () => {
    actAs(fx.users.finance);
    const [restricted, open] = await citations();
    expect(restricted).toMatchObject({ title: "Restricted source", restricted: true, documentId: null, url: null });
    expect(open).toMatchObject({ title: "Public channel", documentId: fx.docs.adminSlack });
    const exported = await (await exportChat(req("/x"), sid(chat))).text();
    expect(exported).not.toContain("Layoff plan");
    expect(exported).toContain("Public channel");
  });

  it("someone on the file's access list sees it", async () => {
    actAs(fx.users.dev);
    const [restricted] = await citations();
    expect(restricted.title).toBe("Layoff plan");
  });

  it("a deleted document can't be checked, so it is redacted", async () => {
    await prisma.document.delete({ where: { id: restrictedDoc } });
    actAs(fx.users.dev);
    const [gone, open] = await citations();
    expect(gone.restricted).toBe(true);
    expect(open.title).toBe("Public channel");
  });
});

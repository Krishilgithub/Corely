import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const events = vi.hoisted(() => ({ emitted: [] as Array<{ type: string; payload: Record<string, unknown> }> }));
vi.mock("@/lib/events", () => ({
  emitEvent: vi.fn(async (type: string, payload: Record<string, unknown>) => {
    events.emitted.push({ type, payload });
  }),
}));
vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { getDocumentAccessContext } = await import("@/lib/document-access");
const { fingerprintFromEvidence, listInsightsFor, setDismissed, setResolved, upsertInsights } = await import("./store");
const { draftsFromModel, findStaleKnowledge, staleDaysFor } = await import("./generate");
const { everyoneSourceIds } = await import("@/lib/memory/access");
const insightRoute = await import("@/app/api/insights/[id]/route");
const contentRoute = await import("@/app/api/insights/content/route");

describe("draftsFromModel", () => {
  const items = [
    { ref: "M1", text: "Launch blocked: waiting on legal review of the DPA", evidence: { documentId: "d1", title: "Launch notes" }, projectIds: ["p1"] },
    { ref: "D1", text: "Vendor contract renews on 1 Dec", evidence: { documentId: "d2", title: "Contract" }, projectIds: [] },
  ];
  it("keeps insights with real evidence and drops quotes that are not in the item", () => {
    const drafts = draftsFromModel(
      {
        insights: [
          { kind: "blocker", title: "Launch waiting on legal", body: "b", severity: "high", evidence: [{ ref: "m1", quote: "waiting on legal review" }, { ref: "D1", quote: "made up" }] },
          { kind: "risk", title: "No evidence", body: "b", severity: "low", evidence: [{ ref: "X9", quote: null }] },
        ],
      },
      items
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0].evidence).toEqual([
      { documentId: "d1", title: "Launch notes", quote: "waiting on legal review" },
      { documentId: "d2", title: "Contract", quote: null },
    ]);
    expect(drafts[0].projectId).toBe("p1");
    // Same kind + same evidence → same fingerprint, whatever the wording.
    expect(drafts[0].fingerprint).toBe(fingerprintFromEvidence("blocker", [{ documentId: "d2", title: "x" }, { documentId: "d1", title: "y" }]));
  });
  it("rejects malformed output", () => {
    expect(draftsFromModel({ insights: [{ kind: "nonsense" }] }, items)).toEqual([]);
    expect(draftsFromModel(null, items)).toEqual([]);
  });
  it("reads the stale threshold from settings, then env, within bounds", () => {
    expect(staleDaysFor({ staleKnowledgeDays: 30 }, {})).toBe(30);
    expect(staleDaysFor({}, { STALE_KNOWLEDGE_DAYS: "120" })).toBe(120);
    expect(staleDaysFor({ staleKnowledgeDays: 1 }, {})).toBe(90);
  });
});

describeDb("insight store and routes (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const ev = (documentId: string) => [{ documentId, title: "doc", url: null, quote: null }];

  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("upserts by fingerprint instead of duplicating, and emits insight.created only for high severity", async () => {
    events.emitted = [];
    const draft = { kind: "blocker" as const, title: "Launch blocked", body: "v1", severity: "high" as const, evidence: ev(fx.docs.adminSlack), fingerprint: fingerprintFromEvidence("blocker", ev(fx.docs.adminSlack)) };
    const first = await upsertInsights(fx.workspace.id, [draft, { ...draft, kind: "trend", severity: "low", fingerprint: "low-one", evidence: ev(fx.docs.adminSlack) }]);
    expect(first.created).toHaveLength(2);
    expect(events.emitted.filter((e) => e.type === "insight.created")).toHaveLength(1);
    const again = await upsertInsights(fx.workspace.id, [{ ...draft, title: "Launch still blocked", body: "v2" }]);
    expect(again).toMatchObject({ created: [], updated: 1 });
    const rows = await prisma.insight.findMany({ where: { workspaceId: fx.workspace.id, fingerprint: draft.fingerprint } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Launch still blocked", body: "v2", status: "open" });
  });

  it("dismiss is per person, resolve is for everyone and reopens on new evidence", async () => {
    const row = await prisma.insight.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, kind: "blocker" } });
    const admin = await getDocumentAccessContext(fx.users.admin);
    const dev = await getDocumentAccessContext(fx.users.dev);
    await setDismissed(fx.workspace.id, row.id, fx.users.admin.id, true);
    await setDismissed(fx.workspace.id, row.id, fx.users.admin.id, true); // idempotent
    expect((await listInsightsFor(admin)).map((i) => i.id)).not.toContain(row.id);
    expect((await listInsightsFor(dev)).map((i) => i.id)).toContain(row.id);
    expect((await prisma.insight.findUniqueOrThrow({ where: { id: row.id } })).dismissedBy).toEqual([fx.users.admin.id]);
    await setDismissed(fx.workspace.id, row.id, fx.users.admin.id, false);
    expect((await listInsightsFor(admin)).map((i) => i.id)).toContain(row.id);

    await setResolved(fx.workspace.id, row.id, true);
    expect((await listInsightsFor(dev)).map((i) => i.id)).not.toContain(row.id);
    // Found again with the same evidence: stays resolved. With new evidence: reopens.
    const same = readFingerprint(row);
    await upsertInsights(fx.workspace.id, [{ kind: "blocker", title: row.title, body: row.body, severity: "high", evidence: ev(fx.docs.adminSlack), fingerprint: same }]);
    expect((await prisma.insight.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("resolved");
    await upsertInsights(fx.workspace.id, [{ kind: "blocker", title: row.title, body: row.body, severity: "high", evidence: [...ev(fx.docs.adminSlack), ...ev(fx.docs.adminGmailShared)], fingerprint: same }]);
    expect((await prisma.insight.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("open");
  });

  it("listing hides insights whose evidence the viewer cannot open", async () => {
    await upsertInsights(fx.workspace.id, [{ kind: "risk", title: "From a private mailbox", body: "x", severity: "medium", evidence: ev(fx.docs.devGmail), fingerprint: "mailbox-risk" }]);
    const finance = await getDocumentAccessContext(fx.users.finance);
    const dev = await getDocumentAccessContext(fx.users.dev);
    expect((await listInsightsFor(finance)).map((i) => i.title)).not.toContain("From a private mailbox");
    expect((await listInsightsFor(dev)).map((i) => i.title)).toContain("From a private mailbox");
  });

  it("routes: viewers may dismiss but not resolve; unknown or invisible insights are 404", async () => {
    const row = await prisma.insight.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, kind: "blocker" } });
    const post = (id: string, action: string) =>
      insightRoute.POST(new NextRequest("http://t/x", { method: "POST", body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) });
    actAs(fx.users.viewer);
    expect((await post(row.id, "dismiss")).status).toBe(200);
    expect((await post(row.id, "resolve")).status).toBe(403);
    const hidden = await prisma.insight.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, fingerprint: "mailbox-risk" } });
    // The admin can't open the developer's private mailbox, so its insight doesn't exist for them.
    actAs(fx.users.admin);
    expect((await post(hidden.id, "dismiss")).status).toBe(404);
    expect((await post(row.id, "resolve")).status).toBe(200);
    expect((await post(row.id, "bogus")).status).toBe(400);
    actAs(null);
    expect((await post(row.id, "dismiss")).status).toBe(401);

    actAs(fx.users.finance);
    expect((await contentRoute.GET(new NextRequest("http://t/api/insights/content"))).status).toBe(403); // no insights:read
    actAs(fx.users.admin);
    const list = await (await contentRoute.GET(new NextRequest("http://t/api/insights/content?status=all"))).json();
    expect(list.data.insights.map((i: { title: string }) => i.title)).not.toContain("From a private mailbox");
  });

  it("stale knowledge: heavily cited but old documents, only from everyone-visible sources", async () => {
    const old = new Date(Date.now() - 200 * 86_400_000);
    await prisma.document.updateMany({ where: { id: { in: [fx.docs.adminSlack, fx.docs.devGmail] } }, data: { sourceUpdatedAt: old } });
    const session = await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, title: "t", userId: fx.users.dev.id } });
    for (let i = 0; i < 3; i++) {
      await prisma.chatMessage.create({
        data: { sessionId: session.id, sender: "corely", text: "a", sources: [{ documentId: fx.docs.adminSlack, cited: true }, { documentId: fx.docs.devGmail, cited: true }] },
      });
    }
    const drafts = await findStaleKnowledge(fx.workspace.id, await everyoneSourceIds(fx.workspace.id));
    const docs = drafts.flatMap((d) => d.evidence.map((e) => e.documentId));
    expect(docs).toContain(fx.docs.adminSlack);
    expect(docs).not.toContain(fx.docs.devGmail);
  });
});

function readFingerprint(row: { fingerprint: string }) {
  return row.fingerprint;
}

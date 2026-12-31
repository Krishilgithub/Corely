import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mail = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; html: string; text?: string }> }));
vi.mock("@/lib/email", async (orig) => ({
  ...(await orig<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async (m: { to: string; subject: string; html: string; text?: string }) => {
    mail.sent.push(m);
    return { success: true, provider: "log", delivered: false };
  }),
}));

const { createUnsubscribeToken, verifyUnsubscribeToken } = await import("./token");
const { isDigestDue, readDigestPreferences, DEFAULT_DIGEST_PREFERENCES } = await import("./prefs");
const { renderDigestEmail } = await import("./render");
const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { createAccessFixture } = await import("@/lib/test-access-fixtures");
const { buildDigest } = await import("./build");
const { sendDigest, saveDigestPreferences } = await import("./send");
const unsubscribe = await import("@/app/api/digest/unsubscribe/route");

const USER = "11111111-2222-3333-4444-555555555555";
const env = { JWT_SECRET: "test-secret", NODE_ENV: "test" };

describe("unsubscribe tokens", () => {
  it("round-trips and rejects tampering, other keys and garbage", () => {
    const token = createUnsubscribeToken(USER, env);
    expect(verifyUnsubscribeToken(token, env)).toBe(USER);
    const [payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "99999999-2222-3333-4444-555555555555", p: "digest", v: 1 })).toString("base64url");
    expect(verifyUnsubscribeToken(`${forged}.${sig}`, env)).toBeNull();
    expect(verifyUnsubscribeToken(`${payload}.${sig.slice(0, -2)}xx`, env)).toBeNull();
    expect(verifyUnsubscribeToken(token, { JWT_SECRET: "other", NODE_ENV: "test" })).toBeNull();
    expect(verifyUnsubscribeToken(`${token}.extra`, env)).toBeNull();
    expect(verifyUnsubscribeToken("", env)).toBeNull();
    expect(verifyUnsubscribeToken(null, env)).toBeNull();
  });
  it("prefers DIGEST_TOKEN_SECRET and refuses to sign in production without a secret", () => {
    const t = createUnsubscribeToken(USER, { DIGEST_TOKEN_SECRET: "own", JWT_SECRET: "x" });
    expect(verifyUnsubscribeToken(t, { DIGEST_TOKEN_SECRET: "own" })).toBe(USER);
    expect(verifyUnsubscribeToken(t, { JWT_SECRET: "x" })).toBeNull();
    expect(() => createUnsubscribeToken(USER, { NODE_ENV: "production" })).toThrow(/DIGEST_TOKEN_SECRET/);
  });
});

describe("digest preferences", () => {
  it("fills defaults and ignores junk", () => {
    expect(readDigestPreferences(null)).toEqual(DEFAULT_DIGEST_PREFERENCES);
    const p = readDigestPreferences({ theme: "dark", digest: { frequency: "hourly", sections: { risks: false, bogus: true }, lastSent: { nope: "x" } } });
    expect(p.frequency).toBe("weekly");
    expect(p.sections).toEqual({ decisions: true, risks: false, staleDocs: true, questions: true, automations: true });
    expect(p.lastSent).toEqual({});
  });
  it("is due weekly on Mondays, daily every day, never twice within 20 hours", () => {
    const monday = new Date("2026-11-30T07:40:00Z");
    const tuesday = new Date("2026-12-01T07:40:00Z");
    const weekly = readDigestPreferences({ digest: { frequency: "weekly" } });
    expect(isDigestDue(weekly, USER, monday)).toBe(true);
    expect(isDigestDue(weekly, USER, tuesday)).toBe(false);
    const daily = readDigestPreferences({ digest: { frequency: "daily", lastSent: { [USER]: "2026-12-01T01:00:00Z" } } });
    expect(isDigestDue(daily, USER, tuesday)).toBe(false);
    expect(isDigestDue(readDigestPreferences({ digest: { frequency: "off" } }), USER, monday)).toBe(false);
  });
});

describeDb("digest content respects visibility (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  beforeAll(async () => {
    fx = await createAccessFixture();
    const decision = (title: string, sourceDocumentId: string | null, extra: Record<string, unknown> = {}) =>
      prisma.orgMemory.create({ data: { workspaceId: fx.workspace.id, category: "decision", type: "decision", title, content: title, sourceName: "x", sourceDocumentId, ...extra } });
    await decision("Move to <script>alert(1)</script> annual billing", fx.docs.adminSlack);
    await decision("Give the dev team a raise", fx.docs.devGmail);
    await decision("Dev's private reminder", null, { authorId: fx.users.dev.id, visibility: "private" });
    await prisma.orgMemory.create({ data: { workspaceId: fx.workspace.id, category: "risk", type: "risk", title: "Vendor may churn", content: "x", sourceName: "x", sourceDocumentId: fx.docs.adminSlack } });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("finance gets workspace decisions but not a colleague's mailbox or private notes", async () => {
    const d = await buildDigest(fx.users.finance.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES);
    const titles = Object.values(d!.sections).flat().map((i) => i!.title);
    expect(titles.some((t) => t.includes("annual billing"))).toBe(true);
    expect(titles).toContain("Vendor may churn");
    expect(titles).not.toContain("Give the dev team a raise");
    expect(titles).not.toContain("Dev's private reminder");

    const dev = await buildDigest(fx.users.dev.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES);
    const devTitles = Object.values(dev!.sections).flat().map((i) => i!.title);
    expect(devTitles).toEqual(expect.arrayContaining(["Give the dev team a raise", "Dev's private reminder"]));
  });

  it("only follows the sections the person chose, and never builds for a non-member", async () => {
    const prefs = { ...DEFAULT_DIGEST_PREFERENCES, sections: { decisions: false, risks: true, staleDocs: false, questions: false, automations: false } };
    const d = await buildDigest(fx.users.finance.id, fx.workspace.id, prefs);
    expect(Object.keys(d!.sections)).toEqual(["risks"]);
    const other = await createAccessFixture();
    try {
      expect(await buildDigest(other.users.admin.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES)).toBeNull();
    } finally {
      await other.cleanup();
    }
  });

  it("tells the owner of workflows what they saved and which failed", async () => {
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: fx.workspace.id, title: "Blocker check", desc: "", icon: "Bell", iconBg: "", iconCol: "", triggerType: "Manual", triggerIcon: "Play", triggerDesc: "",
        owner: "DV", ownerBg: "", ownerName: "Dev", createdById: fx.users.dev.id, trigger: { type: "manual" },
        definition: { steps: [{ key: "ask", type: "corely.ask", config: { question: "What is stuck?" } }], minutesSaved: 30 },
      },
    });
    for (const status of ["succeeded", "succeeded", "failed"]) await prisma.workflowRun.create({ data: { workspaceId: fx.workspace.id, workflowId: wf.id, status, trigger: "manual" } });
    const dev = await buildDigest(fx.users.dev.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES);
    expect(dev!.sections.automations).toEqual([
      expect.objectContaining({ title: "Your automations saved about 1 h", detail: expect.stringContaining("3 runs, 1 failed") }),
      expect.objectContaining({ title: "Blocker check", meta: "Needs a look", href: `/dashboard/workflows?workflow=${wf.id}` }),
    ]);
    const finance = await buildDigest(fx.users.finance.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES);
    expect(finance!.sections.automations).toEqual([]);
    await prisma.workflow.delete({ where: { id: wf.id } });
  });

  it("renders escaped HTML and text with a signed unsubscribe link", async () => {
    const d = await buildDigest(fx.users.finance.id, fx.workspace.id, DEFAULT_DIGEST_PREFERENCES);
    const email = renderDigestEmail(d!, "https://corely.example/api/digest/unsubscribe?token=abc");
    expect(email.html).not.toContain("<script>alert(1)</script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.text).toContain("Unsubscribe: https://corely.example/api/digest/unsubscribe?token=abc");
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  it("sends, notifies and records lastSent; unsubscribe turns it off without signing in", async () => {
    mail.sent = [];
    const monday = new Date("2026-11-30T07:40:00Z");
    await saveDigestPreferences(fx.users.finance.id, { frequency: "weekly" });
    const out = await sendDigest(fx.users.finance.id, fx.workspace.id, { now: monday });
    expect(out.status).toBe("sent");
    expect(mail.sent[0].to).toBe(fx.users.finance.email);
    expect(await prisma.notification.count({ where: { userId: fx.users.finance.id, title: "Your Noviant digest" } })).toBe(1);
    const prefs = readDigestPreferences((await prisma.user.findUniqueOrThrow({ where: { id: fx.users.finance.id } })).preferences);
    expect(prefs.lastSent[fx.workspace.id]).toBe(monday.toISOString());
    expect((await sendDigest(fx.users.finance.id, fx.workspace.id, { now: monday })).status).toBe("skipped");

    const link = mail.sent[0].text!.match(/Unsubscribe: (\S+)/)![1];
    const token = new URL(link).searchParams.get("token")!;
    const bad = await unsubscribe.POST(new NextRequest(`http://t/api/digest/unsubscribe?token=${token}x`, { method: "POST" }));
    expect(bad.status).toBe(400);
    // GET only shows a confirmation (link scanners must not unsubscribe people).
    expect((await unsubscribe.GET(new NextRequest(`http://t/api/digest/unsubscribe?token=${token}`))).status).toBe(200);
    expect(readDigestPreferences((await prisma.user.findUniqueOrThrow({ where: { id: fx.users.finance.id } })).preferences).frequency).toBe("weekly");
    const ok = await unsubscribe.POST(new NextRequest(`http://t/api/digest/unsubscribe?token=${token}`, { method: "POST" }));
    expect(ok.status).toBe(200);
    const after = (await prisma.user.findUniqueOrThrow({ where: { id: fx.users.finance.id } })).preferences as Record<string, unknown>;
    expect(readDigestPreferences(after).frequency).toBe("off");
  });
});

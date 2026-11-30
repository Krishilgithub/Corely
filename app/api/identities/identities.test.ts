import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const mail = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string; text?: string }>, fail: false }));
vi.mock("@/lib/email", async (orig) => {
  const real = await orig<typeof import("@/lib/email")>();
  return {
    ...real,
    sendEmail: vi.fn(async (msg: { to: string; subject: string; text?: string }) => {
      if (mail.fail) return { success: false, error: new Error("Email is not configured") };
      mail.sent.push(msg);
      return { success: true, provider: "log", delivered: false };
    }),
  };
});

describeDb("/api/identities (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { actAs } = await import("@/lib/test-access-fixtures");
  const { GET } = await import("./route");
  const { DELETE } = await import("./[identityId]/route");
  const { POST: sendCode } = await import("./email/route");
  const { POST: verify } = await import("./email/verify/route");

  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  let ana = { id: "", email: "" };
  let ben = { id: "", email: "" };
  let anaSlack = "";
  let benSlack = "";

  const json = (url: string, body: unknown) =>
    new NextRequest(`http://test${url}`, { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": "10.0.0.1" } });
  const lastCode = () => /(\d{6})/.exec(mail.sent[mail.sent.length - 1]?.subject ?? "")?.[1] ?? "";
  const del = (id: string) => DELETE(new NextRequest(`http://test/api/identities/${id}`, { method: "DELETE" }), { params: Promise.resolve({ identityId: id }) });

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Ident ${tag}`, slug: `ident-${tag}` } });
    workspaceId = ws.id;
    ana = await prisma.user.create({ data: { workspaceId, email: `ana-${tag}@acme.test` } });
    ben = await prisma.user.create({ data: { workspaceId, email: `ben-${tag}@acme.test` } });
    anaSlack = (await prisma.externalIdentity.create({ data: { userId: ana.id, provider: "slack", externalId: `UA-${tag}`, email: `ana-${tag}@acme.test` } })).id;
    benSlack = (await prisma.externalIdentity.create({ data: { userId: ben.id, provider: "slack", externalId: `UB-${tag}` } })).id;
  });

  beforeEach(async () => {
    mail.sent = [];
    mail.fail = false;
    await prisma.rateLimitBucket.deleteMany({ where: { key: { contains: tag } } }).catch(() => undefined);
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "identity-" } } }).catch(() => undefined);
  });

  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { userId: { in: [ana.id, ben.id] } } });
    await prisma.oAuthState.deleteMany({ where: { userId: { in: [ana.id, ben.id] } } });
    await prisma.auditLog.deleteMany({ where: { workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [ana.id, ben.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  });

  it("requires sign-in", async () => {
    actAs(null);
    expect((await GET()).status).toBe(401);
    expect((await del(anaSlack)).status).toBe(401);
    expect((await sendCode(json("/api/identities/email", { email: "x@y.test" }))).status).toBe(401);
  });

  it("lists only the caller's own identities", async () => {
    actAs(ana);
    const body = await (await GET()).json();
    expect(body.data.primaryEmail).toBe(ana.email);
    expect(body.data.identities.map((i: { id: string }) => i.id)).toEqual([anaSlack]);
    expect(body.data.identities[0]).toMatchObject({ provider: "slack", kind: "account", label: ana.email });
  });

  it("cannot delete someone else's identity (404) and can delete its own", async () => {
    actAs(ana);
    expect((await del(benSlack)).status).toBe(404);
    expect(await prisma.externalIdentity.count({ where: { id: benSlack } })).toBe(1);
    expect((await del("not-a-uuid")).status).toBe(404);

    actAs(ben);
    expect((await del(benSlack)).status).toBe(200);
    expect(await prisma.externalIdentity.count({ where: { id: benSlack } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { workspaceId, action: "identity.delete", targetId: benSlack } })).toBe(1);
  });

  it("hides SSO/SCIM directory links and refuses to delete them", async () => {
    const sso = await prisma.externalIdentity.create({ data: { userId: ana.id, provider: `sso:${tag}`, externalId: `subj-${tag}` } });
    actAs(ana);
    const body = await (await GET()).json();
    expect(body.data.identities.map((i: { id: string }) => i.id)).not.toContain(sso.id);
    expect((await del(sso.id)).status).toBe(404);
    expect(await prisma.externalIdentity.count({ where: { id: sso.id } })).toBe(1);
    await prisma.externalIdentity.delete({ where: { id: sso.id } });
  });

  it("verifies an alternate email with the mailed code, then stores it as provider 'email'", async () => {
    actAs(ana);
    const alt = `Ana.Work-${tag}@Partner.test`;
    const res = await sendCode(json("/api/identities/email", { email: alt }));
    expect(res.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(alt.toLowerCase());
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);
    // The code itself is never stored, only a salted hash.
    const pending = await prisma.oAuthState.findFirst({ where: { userId: ana.id, provider: "email_verification" } });
    expect(pending?.stateHash).not.toContain(code);
    expect(JSON.stringify(pending?.data)).not.toContain(code);

    const wrong = code === "000000" ? "111111" : "000000";
    const bad = await verify(json("/api/identities/email/verify", { email: alt, code: wrong }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/isn't right/);

    // Another user can't use ana's code.
    actAs(ben);
    expect((await verify(json("/api/identities/email/verify", { email: alt, code }))).status).toBe(400);

    actAs(ana);
    const ok = await verify(json("/api/identities/email/verify", { email: alt, code }));
    expect(ok.status).toBe(201);
    expect((await ok.json()).data.identity).toMatchObject({ provider: "email", kind: "verified_email", label: alt.toLowerCase() });
    const row = await prisma.externalIdentity.findFirst({ where: { userId: ana.id, provider: "email" } });
    expect(row?.externalId).toBe(alt.toLowerCase());
    expect(await prisma.auditLog.count({ where: { workspaceId, action: "identity.add_email" } })).toBe(1);

    // Single use.
    expect((await verify(json("/api/identities/email/verify", { email: alt, code }))).status).toBe(400);
    // Asking again for an email already verified is refused without sending mail.
    mail.sent = [];
    expect((await sendCode(json("/api/identities/email", { email: alt }))).status).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });

  it("an email already linked to another user cannot be claimed, even with a valid code", async () => {
    const alt = `shared-${tag}@partner.test`;
    await prisma.externalIdentity.create({ data: { userId: ana.id, provider: "email", externalId: alt, email: alt } });
    actAs(ben);
    await sendCode(json("/api/identities/email", { email: alt }));
    const res = await verify(json("/api/identities/email/verify", { email: alt, code: lastCode() }));
    expect(res.status).toBe(409);
    expect(await prisma.externalIdentity.count({ where: { userId: ben.id, provider: "email" } })).toBe(0);
  });

  it("locks the code after five wrong tries", async () => {
    actAs(ben);
    const alt = `lock-${tag}@partner.test`;
    await sendCode(json("/api/identities/email", { email: alt }));
    const code = lastCode();
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) await verify(json("/api/identities/email/verify", { email: alt, code: wrong }));
    const res = await verify(json("/api/identities/email/verify", { email: alt, code }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Send a new one/);
    expect(await prisma.externalIdentity.count({ where: { userId: ben.id, externalId: alt } })).toBe(0);
  });

  it("refuses an expired code and the caller's own sign-in email", async () => {
    actAs(ben);
    expect((await sendCode(json("/api/identities/email", { email: ben.email.toUpperCase() }))).status).toBe(400);
    const alt = `late-${tag}@partner.test`;
    await sendCode(json("/api/identities/email", { email: alt }));
    await prisma.oAuthState.updateMany({ where: { userId: ben.id, provider: "email_verification", consumedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await verify(json("/api/identities/email/verify", { email: alt, code: lastCode() }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/expired/);
  });

  it("says so (and keeps nothing pending) when email can't be sent", async () => {
    actAs(ben);
    mail.fail = true;
    const res = await sendCode(json("/api/identities/email", { email: `nomail-${tag}@partner.test` }));
    expect(res.status).toBe(503);
    expect(await prisma.oAuthState.count({ where: { userId: ben.id, provider: "email_verification", consumedAt: null } })).toBe(0);
  });

  it("rate-limits codes sent per person", async () => {
    actAs(ana);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await sendCode(json("/api/identities/email", { email: `rl${i}-${tag}@partner.test` }))).status);
    expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});

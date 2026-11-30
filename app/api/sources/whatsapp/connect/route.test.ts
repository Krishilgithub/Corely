/** Connect flows that need input first: the WhatsApp manual form (CSRF via single-use state) and the Zendesk subdomain prompt. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";

describeDb("WhatsApp manual connect and Zendesk subdomain prompt", async () => {
  const { prisma } = await import("@/lib/db");
  const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
  const { GET, POST } = await import("./route");
  const zendesk = await import("../../zendesk/connect/route");
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const saved = { id: process.env.ZENDESK_CLIENT_ID, secret: process.env.ZENDESK_CLIENT_SECRET, wa: process.env.WHATSAPP_APP_ID };
  const PHONE = `6${Date.now()}`.slice(0, 15);

  beforeAll(async () => {
    fx = await createAccessFixture();
    process.env.ZENDESK_CLIENT_ID = "zd-client";
    process.env.ZENDESK_CLIENT_SECRET = "zd-secret";
    delete process.env.WHATSAPP_APP_ID;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    process.env.ZENDESK_CLIENT_ID = saved.id;
    process.env.ZENDESK_CLIENT_SECRET = saved.secret;
    if (saved.wa) process.env.WHATSAPP_APP_ID = saved.wa;
    await prisma.oAuthState.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await fx.cleanup();
  });

  const stateFrom = (html: string) => /name="state" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const formPost = (fields: Record<string, string>) => {
    const body = new URLSearchParams(fields).toString();
    return POST(new NextRequest("http://test/api/sources/whatsapp/connect", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } }));
  };
  const valid = { phoneNumberId: PHONE, wabaId: "31337", accessToken: "EAAG" + "x".repeat(40), appSecret: "0123456789abcdef0123456789abcdef" }; // gitleaks:allow (fake test value)

  it("shows the form (with the no-history notice) only to people who can connect sources", async () => {
    actAs(fx.users.dev);
    const res = await GET(new NextRequest("http://test/api/sources/whatsapp/connect"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("no message history");
    expect(stateFrom(html)).toMatch(/^[\w-]{40,}$/);
    expect(html).not.toContain("Continue with Meta"); // Embedded Signup not configured here

    actAs(fx.users.viewer);
    const denied = await GET(new NextRequest("http://test/api/sources/whatsapp/connect"));
    expect(denied.headers.get("location")).toContain("error=forbidden");
    actAs(null);
    expect((await GET(new NextRequest("http://test/api/sources/whatsapp/connect"))).headers.get("location")).toContain("/login");
  });

  it("refuses a POST without this user's fresh state, or with malformed details, before calling Meta", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    actAs(fx.users.dev);
    const noState = await formPost(valid);
    expect(noState.status).toBe(400);
    expect(await noState.text()).toContain("This form expired");

    // A state issued to someone else is useless.
    actAs(fx.users.admin);
    const adminState = stateFrom(await (await GET(new NextRequest("http://test/api/sources/whatsapp/connect"))).text());
    actAs(fx.users.dev);
    expect(await (await formPost({ ...valid, state: adminState })).text()).toContain("This form expired");

    const devState = stateFrom(await (await GET(new NextRequest("http://test/api/sources/whatsapp/connect"))).text());
    const bad = await formPost({ ...valid, accessToken: "short", state: devState });
    expect(bad.status).toBe(400);
    const html = await bad.text();
    expect(html).toContain("doesn&#39;t look like a Meta access token");
    expect(html).toContain(`value="${PHONE}"`); // non-secret values are kept
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.source.count({ where: { workspaceId: fx.workspace.id, type: "whatsapp" } })).toBe(0);
  });

  it("connects a number after the Graph API accepts the details, private to its owner", async () => {
    const graph = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes(`/${PHONE}?`)) return new Response(JSON.stringify({ id: PHONE, display_phone_number: "+1 555 0100", verified_name: "Acme Shop" }), { status: 200 });
      if (url.includes("/31337/phone_numbers")) return new Response(JSON.stringify({ data: [{ id: PHONE }] }), { status: 200 });
      // The override needs Meta to reach us; here it fails, so the page shows the manual webhook steps.
      if (url.includes("/31337/subscribed_apps")) return new Response(JSON.stringify({ error: { message: "Callback verification failed", code: 2200 } }), { status: 400 });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", graph);
    actAs(fx.users.dev);
    const state = stateFrom(await (await GET(new NextRequest("http://test/api/sources/whatsapp/connect"))).text());
    const res = await formPost({ ...valid, state });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("WhatsApp Business connected");
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, type: "whatsapp" } });
    expect(source.userId).toBe(fx.users.dev.id);
    expect(source.config).toMatchObject({ phoneNumberId: PHONE, permissions: "private", webhook: { status: "manual" } });
    expect(html).toContain(`/api/webhooks/whatsapp/${source.id}`);
    expect(html).not.toContain(valid.accessToken);
    expect(html).not.toContain(valid.appSecret);
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(1);
    // The state was single use.
    expect(await (await formPost({ ...valid, state })).text()).toContain("This form expired");
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });

  it("Zendesk asks for the subdomain, then continues to that account's authorize URL", async () => {
    actAs(fx.users.dev);
    const prompt = await zendesk.GET(new NextRequest("http://test/api/sources/zendesk/connect"));
    expect(prompt.status).toBe(200);
    expect(await prompt.text()).toContain('name="subdomain"');
    const invalid = await zendesk.GET(new NextRequest("http://test/api/sources/zendesk/connect?subdomain=evil.com%2Fx"));
    expect(await invalid.text()).toContain("isn&#39;t a Zendesk subdomain");
    const go = await (await zendesk.GET(new NextRequest("http://test/api/sources/zendesk/connect?subdomain=Acme.zendesk.com"))).text();
    const href = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(go)?.[1]?.replace(/&amp;/g, "&") ?? "";
    const url = new URL(href);
    expect(url.origin).toBe("https://acme.zendesk.com");
    expect(url.pathname).toBe("/oauth/authorizations/new");
    expect(url.searchParams.get("client_id")).toBe("zd-client");
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/sources\/zendesk\/callback$/);
    const row = await prisma.oAuthState.findFirst({ where: { workspaceId: fx.workspace.id, provider: "zendesk" }, orderBy: { createdAt: "desc" } });
    expect(row?.data).toEqual({ subdomain: "acme" });
  });
});

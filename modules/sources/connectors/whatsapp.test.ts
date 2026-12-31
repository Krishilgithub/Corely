import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import {
  contactLabel,
  groupWhatsappMessages,
  mergeWhatsappChunks,
  parseWhatsappWebhook,
  renderTemplateText,
  whatsappMessageChunks,
  type WaInboxMessage,
} from "./whatsapp-messages";
import { signWhatsappPayload, verifyWhatsappSignature, verifyWhatsappWebhookChallenge } from "./whatsapp-webhooks";
import { appSecretProof, isMetaMediaHost } from "./whatsapp-api";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));

function delivery(phoneNumberId: string, messages: unknown[], opts: { echoes?: unknown[]; contacts?: unknown[] } = {}) {
  const changes: unknown[] = [
    { field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId, display_phone_number: "15550001111" }, contacts: opts.contacts ?? [{ wa_id: "447700900123", profile: { name: "Ana" } }], messages } },
  ];
  if (opts.echoes) changes.push({ field: "smb_message_echoes", value: { metadata: { phone_number_id: phoneNumberId }, message_echoes: opts.echoes } });
  return { object: "whatsapp_business_account", entry: [{ id: "waba-1", changes }] };
}

const text = (id: string, ts: number, body: string, from = "447700900123") => ({ id, from, timestamp: String(ts), type: "text", text: { body } });

describe("WhatsApp webhook verification", () => {
  const secret = "app-secret-123";
  it("accepts only a correct X-Hub-Signature-256", () => {
    const raw = JSON.stringify({ a: 1 });
    expect(verifyWhatsappSignature(raw, signWhatsappPayload(raw, secret), secret)).toBe(true);
    expect(verifyWhatsappSignature(raw, signWhatsappPayload(raw, secret).toUpperCase().replace("SHA256", "sha256"), secret)).toBe(true);
    expect(verifyWhatsappSignature(raw + " ", signWhatsappPayload(raw, secret), secret)).toBe(false);
    expect(verifyWhatsappSignature(raw, signWhatsappPayload(raw, "other"), secret)).toBe(false);
    expect(verifyWhatsappSignature(raw, null, secret)).toBe(false);
    expect(verifyWhatsappSignature(raw, signWhatsappPayload(raw, secret), null)).toBe(false);
  });
  it("answers the GET challenge only for the right verify token", () => {
    const q = (o: Record<string, string>) => new URLSearchParams(o);
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "1158201444" }), "tok")).toBe("1158201444");
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1" }), "tok")).toBeNull();
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "unsubscribe", "hub.verify_token": "tok", "hub.challenge": "1" }), "tok")).toBeNull();
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "<script>" }), "tok")).toBeNull();
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }), "")).toBeNull();
    expect(verifyWhatsappWebhookChallenge(q({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "1" }), null)).toBeNull();
  });
  it("computes appsecret_proof and allowlists Meta media hosts", () => {
    expect(appSecretProof("token", "secret")).toMatch(/^[0-9a-f]{64}$/);
    expect(isMetaMediaHost("https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1")).toBe(true);
    expect(isMetaMediaHost("https://evil.example/fbsbx.com")).toBe(false);
    expect(isMetaMediaHost("http://lookaside.fbsbx.com/x")).toBe(false);
  });
});

describe("WhatsApp message parsing and grouping", () => {
  it("normalises incoming messages and business-app echoes, ignoring statuses", () => {
    const payload = delivery(
      "111",
      [
        text("wamid.1", 1764500000, "Hello, is my order shipped?"),
        { id: "wamid.2", from: "447700900123", timestamp: "1764500060", type: "document", document: { id: "9001", filename: "invoice.pdf", mime_type: "application/pdf", caption: "my invoice" } },
        { id: "wamid.3", from: "447700900123", timestamp: "1764500070", type: "image", image: { id: "9002", caption: "photo of box" } },
      ],
      { echoes: [{ id: "wamid.4", from: "15550001111", to: "447700900123", timestamp: "1764500100", type: "text", text: { body: "Yes, today" } }] }
    );
    (payload.entry[0].changes as unknown[]).push({ field: "messages", value: { metadata: { phone_number_id: "111" }, statuses: [{ id: "wamid.x", status: "read" }] } });
    const parsed = parseWhatsappWebhook(payload).get("111")!;
    expect(parsed.map(m => [m.id, m.direction, m.contactWaId])).toEqual([
      ["wamid.1", "in", "447700900123"],
      ["wamid.2", "in", "447700900123"],
      ["wamid.3", "in", "447700900123"],
      ["wamid.4", "out", "447700900123"],
    ]);
    expect(parsed[0]).toMatchObject({ contactName: "Ana", text: "Hello, is my order shipped?", timestamp: 1764500000 });
    expect(parsed[1]).toMatchObject({ text: "[Document: invoice.pdf] my invoice", media: { id: "9001", mimeType: "application/pdf", filename: "invoice.pdf" } });
    expect(parsed[2]).toMatchObject({ text: "[Image] photo of box", media: null });
    expect(parseWhatsappWebhook({ object: "page", entry: [] }).size).toBe(0);
  });

  it("groups per contact per day in the source's time zone and collapses duplicates", () => {
    const base = { phoneNumberId: "111", direction: "in" as const, type: "text" };
    const msgs: WaInboxMessage[] = [
      { ...base, id: "a", contactWaId: "1", timestamp: Date.UTC(2026, 10, 30, 23, 30) / 1000, text: "late UTC" },
      { ...base, id: "b", contactWaId: "1", timestamp: Date.UTC(2026, 10, 30, 10, 0) / 1000, text: "morning" },
      { ...base, id: "c", contactWaId: "2", timestamp: Date.UTC(2026, 10, 30, 10, 0) / 1000, text: "other contact" },
      { ...base, id: "b", contactWaId: "1", timestamp: Date.UTC(2026, 10, 30, 10, 0) / 1000, text: "morning", contactName: "Bo" },
    ];
    const utc = groupWhatsappMessages(msgs, "UTC");
    expect(utc.map(g => [g.externalId, g.messages.map(m => m.id)])).toEqual([
      ["whatsapp-111-1-2026-11-30", ["b", "a"]],
      ["whatsapp-111-2-2026-11-30", ["c"]],
    ]);
    expect(utc[0].contactName).toBe("Bo");
    // 23:30 UTC is already the next day in Kolkata.
    const ist = groupWhatsappMessages(msgs, "Asia/Kolkata");
    expect(ist.map(g => g.externalId).sort()).toEqual(["whatsapp-111-1-2026-11-30", "whatsapp-111-1-2026-12-01", "whatsapp-111-2-2026-11-30"]);
  });

  it("makes one timed chunk per message and merges new messages into a day's chunks", () => {
    const ctx = { contact: contactLabel("Ana", "447700900123"), business: "Acme", timeZone: "UTC" };
    const m1: WaInboxMessage = { id: "m1", phoneNumberId: "1", direction: "in", contactWaId: "447700900123", timestamp: 1764500000, type: "text", text: "Hi" };
    const m2: WaInboxMessage = { ...m1, id: "m2", direction: "out", timestamp: 1764500100, text: "Hello!", authorName: "Sam via Noviant" };
    const [c1] = whatsappMessageChunks(m1, ctx);
    expect(c1.content).toBe("[WhatsApp · Ana (+447700900123) · 2025-11-30 10:53 UTC] Ana (+447700900123): Hi");
    expect(c1.sourceUpdatedAt?.getTime()).toBe(1764500000 * 1000);
    expect(c1.metadata).toEqual({ waMessageId: "m1", direction: "in", messageType: "text" });
    const [c2] = whatsappMessageChunks(m2, ctx);
    expect(c2.content).toContain("Sam via Noviant (Acme) → customer: Hello!");
    const long = whatsappMessageChunks({ ...m1, id: "m3", text: "word ".repeat(1000) }, ctx);
    expect(long.length).toBeGreaterThan(1);
    expect(long.map(c => (c.metadata as { part?: number }).part)).toEqual(long.map((_, i) => i));

    const merged = mergeWhatsappChunks([c2, c1], [{ ...c1, content: "edited" }, ...long]);
    expect(merged.map(c => (c.metadata as { waMessageId: string }).waMessageId)).toEqual(["m1", ...long.map(() => "m3"), "m2"]);
    expect(merged.find(c => (c.metadata as { waMessageId: string }).waMessageId === "m1")?.content).toBe("edited");
    expect(merged[merged.length - 1].metadata).toMatchObject({ waMessageId: "m2" });
  });

  it("renders template placeholders", () => {
    expect(renderTemplateText("Hi {{1}}, order {{2}} ships {{3}}", [{ value: "Ana" }, { value: "#42" }])).toBe("Hi Ana, order #42 ships {{3}}");
    expect(renderTemplateText("Hi {{first_name}}", [{ name: "first_name", value: "Ana" }])).toBe("Hi Ana");
  });
});

describeDb("WhatsApp webhooks → inbox → day documents (Postgres)", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let fx: Awaited<ReturnType<typeof import("@/lib/jobs/test-fixtures").createWorkspaceFixture>>;
  const APP_SECRET = "per-source-app-secret";
  const VERIFY = "per-source-verify-token";
  const PHONE = `9${Date.now()}`.slice(0, 15);
  const originalEnvSecret = process.env.WHATSAPP_APP_SECRET;

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).prisma;
    const { encrypt } = await import("@/lib/crypto");
    const { createWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    fx = await createWorkspaceFixture("whatsapp");
    await prisma.source.update({
      where: { id: fx.source.id },
      data: {
        accessToken: encrypt("wa-token"),
        config: { phoneNumberId: PHONE, wabaId: "777", connection: "manual", appSecret: encrypt(APP_SECRET), verifyToken: encrypt(VERIFY), verifiedName: "Acme Support", permissions: "private" },
      },
    });
    delete process.env.WHATSAPP_APP_SECRET;
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });
  afterAll(async () => {
    process.env.WHATSAPP_APP_SECRET = originalEnvSecret;
    const { deleteWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const post = async (route: "source" | "app", body: unknown, secret = APP_SECRET, signature?: string) => {
    const raw = JSON.stringify(body);
    const headers = { "x-hub-signature-256": signature ?? signWhatsappPayload(raw, secret), "content-type": "application/json" };
    if (route === "source") {
      const { POST } = await import("@/app/api/webhooks/whatsapp/[sourceId]/route");
      return POST(new NextRequest(`http://test/api/webhooks/whatsapp/${fx.source.id}`, { method: "POST", body: raw, headers }), { params: Promise.resolve({ sourceId: fx.source.id }) });
    }
    const { POST } = await import("@/app/api/webhooks/whatsapp/route");
    return POST(new NextRequest("http://test/api/webhooks/whatsapp", { method: "POST", body: raw, headers }));
  };
  const inbox = async () => ((await prisma.source.findUnique({ where: { id: fx.source.id }, select: { syncCursor: true } }))?.syncCursor as { inbox?: WaInboxMessage[] }).inbox ?? [];

  it("GET verification uses the source's own verify token", async () => {
    const { GET } = await import("@/app/api/webhooks/whatsapp/[sourceId]/route");
    const get = (token: string, id = fx.source.id) =>
      GET(new NextRequest(`http://test/api/webhooks/whatsapp/${id}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=424242`), { params: Promise.resolve({ sourceId: id }) });
    const ok = await get(VERIFY);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("424242");
    expect((await get("wrong")).status).toBe(403);
    expect((await get(VERIFY, randomUUID())).status).toBe(403);
  });

  it("rejects unsigned or wrongly signed deliveries and stores nothing", async () => {
    const body = delivery(PHONE, [text("wamid.bad", 1764500000, "x")]);
    expect((await post("source", body, "wrong-secret")).status).toBe(401);
    expect((await post("source", body, APP_SECRET, "")).status).toBe(401);
    expect((await post("app", body, "wrong-secret")).status).toBe(401);
    expect(await inbox()).toHaveLength(0);
  });

  it("stores verified messages in the inbox and queues a debounced sync", async () => {
    const res = await post("source", delivery(PHONE, [text("wamid.A1", Date.UTC(2026, 10, 30, 9, 0) / 1000, "Where is my order?")]));
    expect(res.status).toBe(200);
    // The app-level URL routes by phone number id and checks the source's secret.
    const res2 = await post("app", delivery(PHONE, [text("wamid.A2", Date.UTC(2026, 10, 30, 9, 5) / 1000, "Order #42")]));
    expect(res2.status).toBe(200);
    // Another number's messages never reach this source.
    await post("source", delivery("123456", [text("wamid.other", 1764500000, "not ours")]));
    expect((await inbox()).map(m => m.id)).toEqual(["wamid.A1", "wamid.A2"]);
    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ sourceId: fx.source.id, trigger: "webhook" });
    expect(jobs[0].runAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("the sync writes one document per contact per day with per-message chunks, then merges later messages", async () => {
    const { startSyncRun, finishSyncRun } = await import("@/modules/sources/pipeline");
    const { runWhatsappSync } = await import("./whatsapp");
    const continueLater = vi.fn(async () => undefined);
    // A small text document to download and read.
    await post(
      "source",
      delivery(PHONE, [{ id: "wamid.A3", from: "447700900123", timestamp: String(Date.UTC(2026, 10, 30, 9, 6) / 1000), type: "document", document: { id: "555", filename: "receipt.txt", mime_type: "text/plain" } }])
    );
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/555?")) return new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=555", mime_type: "text/plain", file_size: 30 }), { status: 200 });
      if (url.startsWith("https://lookaside.fbsbx.com/")) return new Response("Receipt total: 99 EUR", { status: 200, headers: { "content-type": "text/plain" } });
      return new Response("{}", { status: 404 });
    });

    let run = await startSyncRun({ sourceId: fx.source.id, trigger: "webhook" });
    expect(await runWhatsappSync(fx.source.id, { runId: run.id, trigger: "webhook" }, { fetch: fetchMock as unknown as typeof fetch, continueLater })).toEqual({ status: "succeeded" });
    await finishSyncRun(run.id, { status: "succeeded" });
    // appsecret_proof was sent with the Graph call.
    expect(String(fetchMock.mock.calls[0][0])).toContain("appsecret_proof=");

    const doc = await prisma.document.findUnique({
      where: { sourceId_externalId: { sourceId: fx.source.id, externalId: `whatsapp-${PHONE}-447700900123-2026-11-30` } },
      include: { chunks: { orderBy: { chunkIndex: "asc" } } },
    });
    expect(doc).toMatchObject({ title: "WhatsApp: Ana (+447700900123) · 2026-11-30", url: "https://wa.me/447700900123", aclMode: "source", fileType: "whatsapp_chat" });
    expect(doc!.chunks.map(c => (c.metadata as { waMessageId: string }).waMessageId)).toEqual(["wamid.A1", "wamid.A2", "wamid.A3"]);
    expect(doc!.chunks[0].sourceUpdatedAt?.toISOString()).toBe("2026-11-30T09:00:00.000Z");
    expect(doc!.chunks[2].content).toContain("Receipt total: 99 EUR");
    expect(await inbox()).toHaveLength(0);
    expect(continueLater).not.toHaveBeenCalled();

    // A later delivery (and a webhook retry of an old message) merges into the same day document.
    await post("source", delivery(PHONE, [text("wamid.A1", Date.UTC(2026, 10, 30, 9, 0) / 1000, "Where is my order?"), text("wamid.A4", Date.UTC(2026, 10, 30, 18, 0) / 1000, "Thanks!")]));
    run = await startSyncRun({ sourceId: fx.source.id, trigger: "webhook" });
    await runWhatsappSync(fx.source.id, { runId: run.id, trigger: "webhook" }, { fetch: fetchMock as unknown as typeof fetch, continueLater });
    await finishSyncRun(run.id, { status: "succeeded" });
    const again = await prisma.document.findUnique({ where: { id: doc!.id }, include: { chunks: { orderBy: { chunkIndex: "asc" } } } });
    expect(again!.chunks.map(c => (c.metadata as { waMessageId: string }).waMessageId)).toEqual(["wamid.A1", "wamid.A2", "wamid.A3", "wamid.A4"]);
    expect(again!.chunks[2].content).toContain("Receipt total: 99 EUR");
    expect(again!.metadata).toMatchObject({ contactName: "Ana", messageCount: 4, day: "2026-11-30" });
    expect(fetchMock.mock.calls.filter(c => String(c[0]).includes("/555?"))).toHaveLength(1); // not downloaded twice
  });

  it("keeps messages in the inbox when embedding fails, and the scheduled run checks the token", async () => {
    const { startSyncRun, finishSyncRun } = await import("@/modules/sources/pipeline");
    const { runWhatsappSync } = await import("./whatsapp");
    await post("source", delivery(PHONE, [text("wamid.B1", Date.UTC(2026, 11, 1, 9, 0) / 1000, "New day")]));
    embed.mockRejectedValue(new Error("embedding service down"));
    let run = await startSyncRun({ sourceId: fx.source.id, trigger: "webhook" });
    expect(await runWhatsappSync(fx.source.id, { runId: run.id, trigger: "webhook" }, { continueLater: async () => undefined })).toEqual({ status: "partial" });
    await finishSyncRun(run.id, { status: "partial" });
    expect((await inbox()).map(m => m.id)).toEqual(["wamid.B1"]);

    embed.mockImplementation(fakeVectors);
    const graph = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain(`/${PHONE}?fields=`);
      return new Response(JSON.stringify({ id: PHONE, display_phone_number: "+1 555 000 1111", verified_name: "Acme Support Ltd" }), { status: 200 });
    });
    run = await startSyncRun({ sourceId: fx.source.id, trigger: "schedule" });
    expect(await runWhatsappSync(fx.source.id, { runId: run.id, trigger: "schedule" }, { fetch: graph as unknown as typeof fetch })).toEqual({ status: "succeeded" });
    await finishSyncRun(run.id, { status: "succeeded" });
    expect(await inbox()).toHaveLength(0);
    const src = await prisma.source.findUnique({ where: { id: fx.source.id }, select: { config: true } });
    expect(src!.config).toMatchObject({ verifiedName: "Acme Support Ltd", permissions: "private", phoneNumberId: PHONE });

    // A revoked token fails the scheduled run with a reconnect message.
    const revoked = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Session has expired", code: 190 } }), { status: 401 }));
    run = await startSyncRun({ sourceId: fx.source.id, trigger: "schedule" });
    await expect(runWhatsappSync(fx.source.id, { runId: run.id, trigger: "schedule" }, { fetch: revoked as unknown as typeof fetch })).rejects.toThrow(/Reconnect WhatsApp/);
    await finishSyncRun(run.id, { status: "failed", error: "revoked" });
  });

  it("manual connect validates against the Graph API and subscribes the source's own callback", async () => {
    const { connectWhatsappNumber, WhatsappConnectError } = await import("./whatsapp");
    const { decrypt } = await import("@/lib/crypto");
    const phone = `8${Date.now()}`.slice(0, 15);
    const calls: Array<{ url: string; body?: unknown }> = [];
    const graph = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes(`/${phone}?`)) return new Response(JSON.stringify({ id: phone, display_phone_number: "+1 555 222", verified_name: "Shop" }), { status: 200 });
      if (url.includes("/888/phone_numbers")) return new Response(JSON.stringify({ data: [{ id: phone }] }), { status: 200 });
      if (url.includes("/999/phone_numbers")) return new Response(JSON.stringify({ data: [{ id: "1" }] }), { status: 200 });
      if (url.includes("/888/subscribed_apps")) return new Response(JSON.stringify({ success: true }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    const base = { workspaceId: fx.workspace.id, userId: fx.user.id, token: "sys-user-token", phoneNumberId: phone, appSecret: "abcdef0123456789abcdef0123456789", connection: "manual" as const }; // gitleaks:allow (fake test value)
    await expect(connectWhatsappNumber({ ...base, wabaId: "999" }, { fetch: graph as unknown as typeof fetch })).rejects.toBeInstanceOf(WhatsappConnectError);

    const result = await connectWhatsappNumber({ ...base, wabaId: "888" }, { fetch: graph as unknown as typeof fetch });
    expect(result.created).toBe(true);
    expect(result.webhook.status).toBe("subscribed");
    const sub = calls.find(c => c.url.includes("/subscribed_apps"))!;
    expect(sub.body).toEqual({ override_callback_uri: expect.stringMatching(new RegExp(`/api/webhooks/whatsapp/${result.source.id}$`)), verify_token: result.webhook.verifyToken });
    const row = await prisma.source.findUnique({ where: { id: result.source.id } });
    expect(row!.accessToken).not.toContain("sys-user-token");
    expect(decrypt(row!.accessToken!)).toBe("sys-user-token");
    expect(row!.config).toMatchObject({ phoneNumberId: phone, wabaId: "888", permissions: "private", webhook: { status: "subscribed" } });
    expect(JSON.stringify(row!.config)).not.toContain(base.appSecret);
    expect(row!.syncIntervalMinutes).toBe(24 * 60);

    // Reconnecting the same number updates the same source and keeps its verify token.
    const again = await connectWhatsappNumber({ ...base, wabaId: "888", token: "rotated" }, { fetch: graph as unknown as typeof fetch });
    expect(again.source.id).toBe(result.source.id);
    expect(again.created).toBe(false);
    expect(again.webhook.verifyToken).toBe(result.webhook.verifyToken);
  });
});

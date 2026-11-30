/**
 * POST /api/webhooks/gmail: off without configuration, 401 without a valid Pub/Sub token, and a
 * verified delivery queues the mailbox's syncs. Token checks themselves: gmail-push.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ configured: true, verified: true }));

vi.mock("@/modules/sources/connectors/gmail-push", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/sources/connectors/gmail-push")>();
  return {
    ...real,
    gmailPushConfig: vi.fn(() => (state.configured ? { topic: "projects/p/topics/t", serviceAccount: "sa@p.iam.gserviceaccount.com", audience: "https://x/api/webhooks/gmail" } : null)),
    verifyGmailPushWebhook: vi.fn(async () => state.verified),
    queueGmailPushSync: vi.fn(async () => 1),
  };
});

const { verifyGmailPushWebhook, queueGmailPushSync } = await import("@/modules/sources/connectors/gmail-push");
const { POST } = await import("./route");

const push = (data: unknown, auth = "Bearer a.b.c") =>
  new NextRequest("https://x/api/webhooks/gmail", {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify({ message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId: "m1" }, subscription: "projects/p/subscriptions/s" }),
  });

describe("POST /api/webhooks/gmail", () => {
  beforeEach(() => {
    state.configured = true;
    state.verified = true;
    vi.clearAllMocks();
  });

  it("is off (404) when Gmail push isn't configured", async () => {
    state.configured = false;
    const res = await POST(push({ emailAddress: "a@b.test", historyId: "1" }));
    expect(res.status).toBe(404);
    expect(queueGmailPushSync).not.toHaveBeenCalled();
  });

  it("refuses a delivery whose token doesn't verify", async () => {
    state.verified = false;
    const res = await POST(push({ emailAddress: "a@b.test", historyId: "1" }, "Bearer forged.token.here"));
    expect(res.status).toBe(401);
    expect(verifyGmailPushWebhook).toHaveBeenCalledWith("Bearer forged.token.here");
    expect(queueGmailPushSync).not.toHaveBeenCalled();
  });

  it("queues the mailbox's syncs for a verified delivery", async () => {
    const res = await POST(push({ emailAddress: "Ana@Acme.test", historyId: 77 }));
    expect(res.status).toBe(200);
    expect(queueGmailPushSync).toHaveBeenCalledWith({ emailAddress: "ana@acme.test", historyId: "77" });
    expect((await res.json()).data).toMatchObject({ status: "queued", sources: 1 });
  });

  it("acknowledges (200) a verified message it can't use, so Pub/Sub doesn't redeliver it", async () => {
    const res = await POST(push({ nothing: true }));
    expect(res.status).toBe(200);
    expect(queueGmailPushSync).not.toHaveBeenCalled();
  });
});

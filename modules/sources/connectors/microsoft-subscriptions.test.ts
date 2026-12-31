import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./microsoft-test-harness")).fakeDb.prisma }));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s.replace(/^enc:/, ""), encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/jobs/queue", () => {
  class RescheduleJobError extends Error {
    constructor(readonly delayMs: number, message = "Rescheduled") {
      super(message);
    }
  }
  return { enqueue: vi.fn(async () => ({ id: "job", deduped: false })), RescheduleJobError };
});

import { enqueue } from "@/lib/jobs/queue";
import { GraphClient } from "./microsoft-graph";
import { createFetchRouter, fakeDb, json, msSource, resetFakeDb } from "./microsoft-test-harness";
import {
  changeTypeFor,
  ensureGraphSubscriptions,
  handleSubscriptionsRenew,
  lifetimeMinutesFor,
  parseNotifications,
  verifyGraphWebhookClientState,
} from "./microsoft-subscriptions";

const client = (r: ReturnType<typeof createFetchRouter>) => new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: async () => undefined });

beforeEach(() => {
  resetFakeDb();
  vi.clearAllMocks();
  process.env.MICROSOFT_CLIENT_ID = "cid";
  process.env.MICROSOFT_CLIENT_SECRET = "secret";
  delete process.env.MICROSOFT_GRAPH_NOTIFICATIONS;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

describe("clientState verification and payload parsing", () => {
  const config = { notificationSecret: "enc:s3cret-state" };
  it("accepts only the source's own secret", () => {
    expect(verifyGraphWebhookClientState(config, "s3cret-state")).toBe(true);
    expect(verifyGraphWebhookClientState(config, "s3cret-statX")).toBe(false);
    expect(verifyGraphWebhookClientState(config, "")).toBe(false);
    expect(verifyGraphWebhookClientState(config, null)).toBe(false);
    expect(verifyGraphWebhookClientState({}, "s3cret-state")).toBe(false);
  });

  it("keeps well-formed notifications only", () => {
    const parsed = parseNotifications({
      value: [
        { subscriptionId: "sub-1", clientState: "x", changeType: "created", resource: "Users/u/Messages/m", tenantId: "t" },
        { subscriptionId: "sub-2", clientState: "y", lifecycleEvent: "reauthorizationRequired" },
        { clientState: "no-id" },
        "junk",
      ],
    });
    expect(parsed.map(p => p.subscriptionId)).toEqual(["sub-1", "sub-2"]);
    expect(parsed[1].lifecycleEvent).toBe("reauthorizationRequired");
    expect(parseNotifications({})).toEqual([]);
  });

  it("uses the right change types and lifetimes", () => {
    expect(changeTypeFor("drives/abc/root")).toBe("updated");
    expect(changeTypeFor("me/drive/root")).toBe("updated");
    expect(changeTypeFor("me/messages")).toBe("created,updated,deleted");
    expect(lifetimeMinutesFor("teams/t/channels/c/messages")).toBeLessThanOrEqual(60);
    expect(lifetimeMinutesFor("me/events")).toBeLessThanOrEqual(10080);
  });
});

describe("ensureGraphSubscriptions", () => {
  it("creates missing subscriptions with clientState, renews expiring ones, deletes unwanted ones and records ids", async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const source = msSource("microsoft_outlook", {
      config: { notificationSecret: "enc:client-state" },
      syncCursor: {
        graphSubscriptions: [
          { id: "keep", resource: "me/events", expiresAt: later },
          { id: "renew", resource: "me/messages", expiresAt: soon },
          { id: "drop", resource: "me/old", expiresAt: later },
        ],
      },
    });
    fakeDb.state.source = { ...source };
    const r = createFetchRouter()
      .on("DELETE", "/subscriptions/drop", () => new Response(null, { status: 204 }))
      .on("PATCH", "/subscriptions/renew", { id: "renew", expirationDateTime: later })
      .on("POST", "/subscriptions", { id: "new-1", expirationDateTime: later });

    const { subscriptions, errors } = await ensureGraphSubscriptions(client(r), source, ["me/events", "me/messages", "drives/d1/root"]);
    expect(errors).toEqual([]);
    expect(subscriptions.map(s => s.id).sort()).toEqual(["keep", "new-1", "renew"]);
    const created = r.calls.find(c => c.method === "POST")!.body as Record<string, string>;
    expect(created).toMatchObject({
      resource: "drives/d1/root",
      changeType: "updated",
      clientState: "client-state",
      notificationUrl: "https://noviant.krishilagrawal.dev/api/webhooks/microsoft",
      lifecycleNotificationUrl: "https://noviant.krishilagrawal.dev/api/webhooks/microsoft",
    });
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).graphSubscriptionIds).toEqual(expect.arrayContaining(["keep", "renew", "new-1"]));
    expect(enqueue).toHaveBeenCalledWith("microsoft.subscriptions_renew", { sourceId: "src-ms" }, expect.objectContaining({ dedupeKey: "microsoft.subscriptions_renew:src-ms" }));
  });

  it("re-creates a subscription Graph forgot (404 on renew) and skips everything when notifications are off", async () => {
    const source = msSource("microsoft_calendar", {
      config: { notificationSecret: "enc:cs" },
      syncCursor: { graphSubscriptions: [{ id: "gone", resource: "me/events", expiresAt: new Date(Date.now() + 1000).toISOString() }] },
    });
    fakeDb.state.source = { ...source };
    const r = createFetchRouter()
      .on("PATCH", "/subscriptions/gone", () => json({ error: { code: "ResourceNotFound" } }, 404))
      .on("POST", "/subscriptions", { id: "again", expirationDateTime: new Date(Date.now() + 86_400_000).toISOString() });
    const { subscriptions } = await ensureGraphSubscriptions(client(r), source, ["me/events"]);
    expect(subscriptions.map(s => s.id)).toEqual(["again"]);

    process.env.MICROSOFT_GRAPH_NOTIFICATIONS = "false";
    const r2 = createFetchRouter();
    expect(await ensureGraphSubscriptions(client(r2), source, ["me/events"])).toEqual({ subscriptions: [], errors: [] });
    expect(r2.calls).toHaveLength(0);
  });

  it("the renewal job forces a renew after a lifecycle event and reschedules itself", async () => {
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    fakeDb.state.source = msSource("microsoft_outlook", {
      config: { notificationSecret: "enc:cs", tenantId: "t" },
      syncCursor: { graphResources: ["me/messages"], subscriptionsReauthorize: true, graphSubscriptions: [{ id: "s1", resource: "me/messages", expiresAt: later }] },
    });
    const r = createFetchRouter().on("PATCH", "/subscriptions/s1", { id: "s1", expirationDateTime: later });
    vi.stubGlobal("fetch", r.fetch);
    try {
      await expect(handleSubscriptionsRenew({ sourceId: "src-ms" })).rejects.toMatchObject({ delayMs: expect.any(Number) });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(r.calls.some(c => c.method === "PATCH")).toBe(true);
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).subscriptionsReauthorize).toBeUndefined();
  });
});

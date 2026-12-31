/**
 * Disconnecting a Zendesk source removes the ticket trigger and the webhooks Noviant created
 * (removeZendeskWebhooks), trigger first; already-deleted ones (404) count as removed.
 */
import { describe, expect, it, vi } from "vitest";
import { zendeskClient } from "./zendesk-client";
import { removeZendeskWebhooks } from "./zendesk-webhooks";

function fakeZendesk(status: (path: string) => number) {
  const seen: Array<{ method: string; path: string }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    seen.push({ method: init?.method ?? "GET", path: u.pathname });
    const code = status(u.pathname);
    return new Response(code === 204 ? null : JSON.stringify({ error: "x" }), { status: code });
  }) as unknown as typeof globalThis.fetch;
  const client = zendeskClient("acme", async () => "token", { fetch, sleep: async () => {} });
  return { seen, clientFor: async () => client };
}

const config = {
  zendeskSubdomain: "acme",
  webhook: { status: "active", ticketsWebhookId: "wh-t", triggerId: "77", articlesWebhookId: "wh-a", secrets: [] },
};

describe("removeZendeskWebhooks", () => {
  it("deletes the trigger, then both webhooks", async () => {
    const z = fakeZendesk(() => 204);
    expect(await removeZendeskWebhooks({ id: "s1", config }, z.clientFor)).toBe("removed");
    expect(z.seen).toEqual([
      { method: "DELETE", path: "/api/v2/triggers/77" },
      { method: "DELETE", path: "/api/v2/webhooks/wh-t" },
      { method: "DELETE", path: "/api/v2/webhooks/wh-a" },
    ]);
  });

  it("treats 404 as already gone, and reports other refusals as failed without throwing", async () => {
    const gone = fakeZendesk(() => 404);
    expect(await removeZendeskWebhooks({ id: "s1", config }, gone.clientFor)).toBe("removed");

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const refused = fakeZendesk((p) => (p.includes("triggers") ? 403 : 204));
    expect(await removeZendeskWebhooks({ id: "s1", config }, refused.clientFor)).toBe("failed");
    // The webhooks are still attempted after the trigger failed.
    expect(refused.seen).toHaveLength(3);

    expect(await removeZendeskWebhooks({ id: "s1", config }, async () => { throw new Error("no token"); })).toBe("failed");
  });

  it("does nothing when live updates were never set up", async () => {
    const z = fakeZendesk(() => 204);
    expect(await removeZendeskWebhooks({ id: "s1", config: { zendeskSubdomain: "acme" } }, z.clientFor)).toBe("none");
    expect(await removeZendeskWebhooks({ id: "s1", config: { webhook: { status: "unavailable", error: "admin needed" } } }, z.clientFor)).toBe("none");
    expect(z.seen).toEqual([]);
  });
});

/** POST /api/webhooks/microsoft: validation handshake, clientState check, queued syncs and lifecycle events. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const sources: Array<{ id: string; workspaceId: string; type: string; config: unknown; subs: string[] }> = [];
vi.mock("@/lib/db", () => ({
  prisma: {
    source: {
      findFirst: vi.fn(async ({ where }: { where: { syncCursor: { array_contains: string[] } } }) => {
        const found = sources.find((s) => s.subs.includes(where.syncCursor.array_contains[0]));
        return found ? { id: found.id, workspaceId: found.workspaceId, type: found.type, config: found.config } : null;
      }),
    },
  },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s.replace(/^enc:/, ""), encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/jobs/source-sync", () => ({ enqueueSourceSync: vi.fn(async () => ({ id: "job", deduped: false })) }));
vi.mock("@/modules/sources/connectors/microsoft-subscriptions", async (orig) => ({
  ...(await orig<typeof import("@/modules/sources/connectors/microsoft-subscriptions")>()),
  requestSubscriptionRenewal: vi.fn(async () => undefined),
  rememberPendingResources: vi.fn(async () => undefined),
}));

import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { rememberPendingResources, requestSubscriptionRenewal } from "@/modules/sources/connectors/microsoft-subscriptions";
import { POST } from "./route";

const post = (body: unknown, query = "") =>
  POST(new NextRequest(`https://corely.test/api/webhooks/microsoft${query}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  sources.length = 0;
  sources.push(
    { id: "s-mail", workspaceId: "ws", type: "microsoft_outlook", config: { notificationSecret: "enc:mail-secret" }, subs: ["sub-mail"] },
    { id: "s-teams", workspaceId: "ws", type: "microsoft_teams", config: { notificationSecret: "enc:teams-secret" }, subs: ["sub-teams"] }
  );
});

describe("POST /api/webhooks/microsoft", () => {
  it("echoes the validation token as plain text", async () => {
    const res = await post("", "?validationToken=Validation%3A%20Testing%20client%20application%20reachability%20for%20subscription%20Request-Id%3A%2025bb6f1f");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe("Validation: Testing client application reachability for subscription Request-Id: 25bb6f1f");
    expect(enqueueSourceSync).not.toHaveBeenCalled();
  });

  it("rejects notifications whose clientState does not match the source's secret", async () => {
    const res = await post({ value: [{ subscriptionId: "sub-mail", clientState: "teams-secret", changeType: "created", resource: "me/messages/1" }, { subscriptionId: "unknown", clientState: "mail-secret" }] });
    expect(res.status).toBe(401);
    expect(enqueueSourceSync).not.toHaveBeenCalled();
  });

  it("queues one debounced sync per verified source with the resources as a hint", async () => {
    const res = await post({
      value: [
        { subscriptionId: "sub-mail", clientState: "mail-secret", changeType: "created", resource: "Users/u/Messages/1" },
        { subscriptionId: "sub-mail", clientState: "mail-secret", changeType: "deleted", resource: "Users/u/Messages/2" },
        { subscriptionId: "sub-teams", clientState: "teams-secret", changeType: "created", resource: "teams('t')/channels('c')/messages('1')/replies('2')" },
        { subscriptionId: "sub-teams", clientState: "forged", changeType: "created", resource: "teams('t')/channels('c')/messages('9')" },
      ],
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ data: { accepted: 3 } });
    expect(enqueueSourceSync).toHaveBeenCalledTimes(2);
    expect(enqueueSourceSync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-mail" }),
      "webhook",
      expect.objectContaining({ hint: { provider: "microsoft", resources: ["Users/u/Messages/1", "Users/u/Messages/2"] } })
    );
    expect(rememberPendingResources).toHaveBeenCalledWith("s-teams", ["teams('t')/channels('c')/messages('1')/replies('2')"]);
  });

  it("renews on reauthorizationRequired without syncing; malformed bodies are refused", async () => {
    const res = await post({ value: [{ subscriptionId: "sub-mail", clientState: "mail-secret", lifecycleEvent: "reauthorizationRequired" }] });
    expect(res.status).toBe(202);
    expect(requestSubscriptionRenewal).toHaveBeenCalledWith(expect.objectContaining({ id: "s-mail" }));
    expect(enqueueSourceSync).not.toHaveBeenCalled();
    expect((await post("not json")).status).toBe(400);
    expect((await post({ value: [] })).status).toBe(400);
  });
});

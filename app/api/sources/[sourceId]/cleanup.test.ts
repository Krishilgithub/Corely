/**
 * Disconnect clean-up (DELETE /api/sources/:id → ./cleanup.ts): each tool's push/webhook clean-up
 * runs for its source type, failures and timeouts are reported (never thrown), and tools with
 * nothing to stop are skipped. The route's delete/audit flow is covered in app/api/sources/sources-config.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Source } from "@prisma/client";

const calls = vi.hoisted(() => ({
  stopDriveWatch: vi.fn<(s: unknown) => Promise<unknown>>(async () => "stopped"),
  stopGmailWatch: vi.fn<(s: unknown) => Promise<unknown>>(async () => "stopped"),
  removeCreatedRepoHooks: vi.fn<(s: unknown) => Promise<unknown>>(async () => ({ removed: 1, failed: 0 })),
  deleteGraphSubscriptions: vi.fn<(s: unknown) => Promise<unknown>>(async () => "deleted"),
  removeZendeskWebhooks: vi.fn<(s: unknown) => Promise<unknown>>(async () => "removed"),
  removeAsanaWebhooks: vi.fn<(s: unknown) => Promise<unknown>>(async () => "removed"),
  removeBoxWebhooks: vi.fn<(s: unknown) => Promise<unknown>>(async () => "removed"),
  atlassianClientForSource: vi.fn<(id: string) => Promise<unknown>>(async () => ({ client: true })),
  deleteJiraWebhooks: vi.fn<(c: unknown, ids: number[]) => Promise<void>>(async () => undefined),
}));

vi.mock("@/modules/sources/connectors/google-drive", () => ({ stopDriveWatch: calls.stopDriveWatch }));
vi.mock("@/modules/sources/connectors/gmail-push", () => ({ stopGmailWatch: calls.stopGmailWatch }));
vi.mock("@/modules/sources/connectors/github-webhooks", () => ({ removeCreatedRepoHooks: calls.removeCreatedRepoHooks }));
vi.mock("@/modules/sources/connectors/microsoft-subscriptions", () => ({ deleteGraphSubscriptions: calls.deleteGraphSubscriptions }));
vi.mock("@/modules/sources/connectors/zendesk-webhooks", () => ({ removeZendeskWebhooks: calls.removeZendeskWebhooks }));
vi.mock("@/modules/sources/connectors/asana-webhooks", () => ({ removeAsanaWebhooks: calls.removeAsanaWebhooks }));
vi.mock("@/modules/sources/connectors/box-webhooks", () => ({ removeBoxWebhooks: calls.removeBoxWebhooks }));
vi.mock("@/modules/sources/connectors/atlassian-client", () => ({ atlassianClientForSource: calls.atlassianClientForSource }));
vi.mock("@/modules/sources/connectors/atlassian-webhooks", () => ({ deleteJiraWebhooks: calls.deleteJiraWebhooks }));

const { cleanUpProvider, cleanupIncomplete } = await import("./cleanup");

const source = (type: string, config: Record<string, unknown> = {}) =>
  ({ id: `src-${type}`, workspaceId: "w1", type, config, syncCursor: {}, accessToken: "enc", refreshToken: "enc" }) as unknown as Source;

describe("cleanUpProvider", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it.each([
    ["google_drive", "stopDriveWatch", { pushChannel: "stopped" }],
    ["gmail", "stopGmailWatch", { gmailWatch: "stopped" }],
    ["github", "removeCreatedRepoHooks", { webhooks: { removed: 1, failed: 0 } }],
    ["microsoft_outlook", "deleteGraphSubscriptions", { subscriptions: "deleted" }],
    ["microsoft_onedrive", "deleteGraphSubscriptions", { subscriptions: "deleted" }],
    ["microsoft_teams", "deleteGraphSubscriptions", { subscriptions: "deleted" }],
    ["microsoft_calendar", "deleteGraphSubscriptions", { subscriptions: "deleted" }],
    ["zendesk", "removeZendeskWebhooks", { webhooks: "removed" }],
    ["asana", "removeAsanaWebhooks", { webhooks: "removed" }],
    ["box", "removeBoxWebhooks", { webhooks: "removed" }],
  ] as const)("%s calls %s with the source", async (type, fn, expected) => {
    const s = source(type);
    expect(await cleanUpProvider(s)).toEqual(expected);
    expect(calls[fn]).toHaveBeenCalledWith(s);
  });

  it("deletes the Jira webhooks stored on the source (new and legacy config shapes)", async () => {
    expect(await cleanUpProvider(source("jira", { jiraWebhooks: { ids: [11, 12], projectIds: [], url: "u" } }))).toEqual({ webhooks: "removed" });
    expect(calls.atlassianClientForSource).toHaveBeenCalledWith("src-jira");
    expect(calls.deleteJiraWebhooks).toHaveBeenCalledWith({ client: true }, [11, 12]);
    expect(await cleanUpProvider(source("jira", { jiraWebhookIds: ["13"] }))).toEqual({ webhooks: "removed" });
    expect(calls.deleteJiraWebhooks).toHaveBeenLastCalledWith({ client: true }, [13]);
    expect(await cleanUpProvider(source("jira"))).toEqual({ webhooks: "none" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    calls.deleteJiraWebhooks.mockRejectedValueOnce(new Error("403"));
    expect(await cleanUpProvider(source("jira", { jiraWebhookIds: [1] }))).toEqual({ webhooks: "failed" });
  });

  it("has nothing to do for tools without push (Notion, Slack, uploads…)", async () => {
    for (const type of ["notion", "slack", "linear", "manual_upload", "dropbox", "hubspot", "confluence"]) {
      expect(await cleanUpProvider(source(type))).toBeNull();
    }
  });

  it("reports a throwing helper as failed instead of throwing", async () => {
    calls.removeBoxWebhooks.mockRejectedValueOnce(new Error("Box is down"));
    const result = await cleanUpProvider(source("box"));
    expect(result).toEqual({ webhooks: "failed" });
    expect(cleanupIncomplete(result)).toBe(true);
  });

  it("gives up after the time limit so a slow provider can't hold the disconnect", async () => {
    calls.deleteGraphSubscriptions.mockImplementationOnce(() => new Promise(() => {}));
    const result = await cleanUpProvider(source("microsoft_teams"), 20);
    expect(result).toEqual({ cleanup: "timed_out" });
    expect(cleanupIncomplete(result)).toBe(true);
  });

  it("knows which outcomes left something behind", () => {
    expect(cleanupIncomplete(null)).toBe(false);
    expect(cleanupIncomplete({ pushChannel: "stopped" })).toBe(false);
    expect(cleanupIncomplete({ gmailWatch: "shared" })).toBe(false);
    expect(cleanupIncomplete({ pushChannel: "failed" })).toBe(true);
    expect(cleanupIncomplete({ webhooks: { removed: 1, failed: 2 } })).toBe(true);
  });
});

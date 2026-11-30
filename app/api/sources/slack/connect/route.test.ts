/** Slack connect asks for one consolidated scope list: ingestion, workflow posting and the bot. */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/oauth-state", () => ({
  beginOAuthConnect: vi.fn(async () => ({ ok: true, state: "state-123" })),
  sourcesRedirect: vi.fn((q: Record<string, string>) => new Response(null, { status: 307, headers: { location: `/dashboard/sources?${new URLSearchParams(q)}` } })),
}));

const { GET } = await import("./route");
const { SLACK_BOT_SCOPES } = await import("@/modules/sources/connectors/slack-api");
const { SLACK_WRITE_SCOPES } = await import("@/lib/actions/providers/slack");
const { SLACK_BOT_ANSWER_SCOPES } = await import("@/lib/bots/settings");

describe("GET /api/sources/slack/connect", () => {
  const original = process.env.SLACK_CLIENT_ID;
  afterEach(() => {
    if (original === undefined) delete process.env.SLACK_CLIENT_ID;
    else process.env.SLACK_CLIENT_ID = original;
  });

  it("SLACK_BOT_SCOPES covers the workflow write scopes and everything the bot needs", () => {
    for (const scope of [...SLACK_WRITE_SCOPES, ...SLACK_BOT_ANSWER_SCOPES, "im:read"]) expect(SLACK_BOT_SCOPES).toContain(scope);
    expect(new Set(SLACK_BOT_SCOPES).size).toBe(SLACK_BOT_SCOPES.length);
  });

  it("requests exactly SLACK_BOT_SCOPES with the state and callback", async () => {
    process.env.SLACK_CLIENT_ID = "client-1";
    const res = await GET();
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("scope")!.split(",")).toEqual(SLACK_BOT_SCOPES);
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/sources\/slack\/callback$/);
  });

  it("explains a missing client id instead of redirecting to Slack", async () => {
    delete process.env.SLACK_CLIENT_ID;
    const res = await GET();
    expect(res.headers.get("location")).toContain("error=not_configured");
  });
});

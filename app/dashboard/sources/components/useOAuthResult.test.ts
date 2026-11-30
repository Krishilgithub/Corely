import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const { connectErrorMessage } = await import("./useOAuthResult");

describe("connectErrorMessage", () => {
  it("explains a missing permission", () => {
    const m = connectErrorMessage("forbidden", "slack");
    expect(m.title).toMatch(/can't connect Slack/);
    expect(m.description).toMatch(/role/);
  });

  it("explains a full plan", () => {
    const m = connectErrorMessage("plan_limit", "google_drive");
    expect(m.title).toMatch(/Google Drive.*plan limit/);
    expect(m.description).toMatch(/Billing/);
  });

  it("falls back to the catalog's messages", () => {
    expect(connectErrorMessage("access_denied", "notion").title).toMatch(/Notion wasn't connected/);
  });
});

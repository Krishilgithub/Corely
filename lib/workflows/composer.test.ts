/** Sentence → workflow draft: validation, approval safety and the fallbacks (no network: Claude is mocked). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const structuredCall = vi.fn();
const hasKey = vi.fn(() => true);
vi.mock("@/lib/memory/llm", () => ({ structuredCall: (...a: unknown[]) => structuredCall(...a) }));
vi.mock("@/lib/anthropic", () => ({ hasAnthropicKey: () => hasKey(), anthropic: {} }));
vi.mock("@/lib/db", () => ({ prisma: { workspace: { findUnique: vi.fn(async () => ({ settings: {} })) } } }));
vi.mock("@/lib/usage", () => ({ checkBudget: vi.fn(async () => ({ allowed: true })) }));

const { composeWorkflow, validateCandidate, ComposeError } = await import("./composer");

const proposal = (over: Record<string, unknown> = {}) => ({
  understood: true,
  explanation: "Every Friday at 16:00 Noviant posts this week's decisions to #leadership.",
  title: "Friday decisions",
  desc: "This week's decisions in Slack.",
  icon: "BookOpen",
  trigger: { type: "schedule", cron: "0 16 * * 5", event: null, filters: [] },
  steps: [
    { key: "ask", type: "corely.ask", name: null, configJson: JSON.stringify({ question: "What did we decide this week?" }), whenStep: null, whenEquals: null },
    { key: "post", type: "slack.post_message", name: null, configJson: JSON.stringify({ channel: "#leadership", text: "{{ steps.ask.answer }}" }), whenStep: null, whenEquals: null },
  ],
  minutesSaved: 30,
  ...over,
});
const args = { workspaceId: "00000000-0000-0000-0000-000000000001", userId: "00000000-0000-0000-0000-000000000002", sentence: "Every Friday post our decisions to #leadership", timezone: "Europe/London" };

beforeEach(() => {
  structuredCall.mockReset();
  hasKey.mockReturnValue(true);
});

describe("composeWorkflow", () => {
  it("turns a valid proposal into a draft that is off, in the person's time zone", async () => {
    structuredCall.mockResolvedValueOnce(proposal());
    const res = await composeWorkflow(args);
    expect(res.source).toBe("ai");
    expect(res.draft).toMatchObject({ enabled: false, trigger: { type: "schedule", cron: "0 16 * * 5", timezone: "Europe/London" }, minutesSaved: 30 });
    expect(res.draft!.steps.map((s) => s.type)).toEqual(["corely.ask", "slack.post_message"]);
  });

  it("retries once with the validation error, then gives up", async () => {
    const bad = proposal({ steps: [{ key: "x", type: "made.up", name: null, configJson: "{}", whenStep: null, whenEquals: null }] });
    structuredCall.mockResolvedValueOnce(bad).mockResolvedValueOnce(proposal());
    expect((await composeWorkflow(args)).source).toBe("ai");
    expect(structuredCall.mock.calls[1][0].user).toContain('unknown action "made.up"');

    structuredCall.mockReset();
    structuredCall.mockResolvedValue(bad);
    await expect(composeWorkflow(args)).rejects.toBeInstanceOf(ComposeError);
    expect(structuredCall).toHaveBeenCalledTimes(2);
  });

  it("falls back to the closest template without a Claude key", async () => {
    hasKey.mockReturnValue(false);
    const res = await composeWorkflow({ ...args, sentence: "Tell me which deals have gone quiet so I can follow up" });
    expect(structuredCall).not.toHaveBeenCalled();
    expect(res).toMatchObject({ source: "template", templateId: "deal-followups" });
    expect(res.draft?.trigger).toMatchObject({ timezone: "Europe/London" });
  });

  it("when Claude says it can't be built, explains and suggests a template if one fits", async () => {
    structuredCall.mockResolvedValueOnce(proposal({ understood: false, explanation: "There's no calendar trigger yet." }));
    const res = await composeWorkflow({ ...args, sentence: "Before each customer call, brief me" });
    expect(res.explanation).toContain("There's no calendar trigger yet.");
  });
});

describe("validateCandidate", () => {
  it("never lets a draft skip approval on an action in another tool", () => {
    const res = validateCandidate({
      title: "Post",
      trigger: { type: "manual" },
      definition: { steps: [{ key: "post", type: "slack.post_message", config: { channel: "#x", text: "hi" }, requiresApproval: false }] },
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.draft.steps[0]).not.toHaveProperty("requiresApproval");
  });

  it("rejects an empty workflow and bad step config", () => {
    expect(validateCandidate({ title: "Nothing", trigger: { type: "manual" }, definition: { steps: [] } }).ok).toBe(false);
    const bad = validateCandidate({ title: "x", trigger: { type: "manual" }, definition: { steps: [{ key: "post", type: "slack.post_message", config: { channel: "not a channel!", text: "hi" } }] } });
    expect(bad.ok).toBe(false);
  });
});

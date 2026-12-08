/** Preview: read steps run, everything else is rendered and never called, nothing is stored. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answerAsActor = vi.fn();
const createNotification = vi.fn();
vi.mock("@/lib/workflows/llm", () => ({ answerAsActor: (...a: unknown[]) => answerAsActor(...a), summarizeChangesAsActor: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: (...a: unknown[]) => createNotification(...a) }));
vi.mock("@/lib/db", () => ({ prisma: { source: { findFirst: vi.fn(async () => ({ id: "11111111-1111-1111-1111-111111111111" })) } } }));

const { previewWorkflow, sampleTrigger } = await import("./preview");

const actor = { id: "u1", workspaceId: "w1", email: "a@b.c", name: "Ana", roleId: null, workspaceRole: { permissions: ["*"] } };
const fetchMock = vi.fn();

beforeEach(() => {
  answerAsActor.mockReset();
  createNotification.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("previewWorkflow", () => {
  it("runs Ask for real and shows the Slack post with the answer filled in, without posting", async () => {
    answerAsActor.mockResolvedValue({ answer: "We chose Postgres [1].", sources: [] });
    const res = await previewWorkflow({
      actor,
      title: "Brief",
      trigger: { type: "schedule", cron: "0 9 * * 1", timezone: "UTC" },
      definition: {
        steps: [
          { key: "ask", type: "corely.ask", config: { question: "What did we decide?" } },
          { key: "post", type: "slack.post_message", config: { channel: "#leadership", text: "*Brief*\n{{ steps.ask.answer }}" } },
          { key: "notify", type: "corely.notify", config: { to: "owner", title: "Done", message: "Posted {{ steps.post.ts | default: 'nothing' }}" } },
        ],
      },
    });
    expect(answerAsActor).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
    expect(res.steps.map((s) => s.status)).toEqual(["ran", "would_run", "would_run"]);
    expect(res.steps[1]).toMatchObject({ external: true, needsApproval: true, input: { channel: "#leadership", text: "*Brief*\nWe chose Postgres [1]." } });
    expect(res.steps[2].input).toMatchObject({ message: "Posted nothing" });
  });

  it("follows conditions and stops after a failure", async () => {
    answerAsActor.mockRejectedValue(new Error("This workspace has used its monthly AI budget."));
    const res = await previewWorkflow({
      actor,
      title: "x",
      trigger: { type: "manual" },
      definition: {
        steps: [
          { key: "check", type: "condition", config: { left: "{{ trigger.startedBy }}", operator: "equals", right: "Bob" } },
          { key: "only_bob", type: "corely.notify", config: { title: "Hi", message: "Bob" }, when: { step: "check", equals: true } },
          { key: "ask", type: "corely.ask", config: { question: "Anything new?" } },
          { key: "post", type: "slack.post_message", config: { channel: "#x", text: "{{ steps.ask.answer }}" } },
        ],
      },
    });
    expect(res.steps.map((s) => s.status)).toEqual(["ran", "skipped", "failed", "skipped"]);
    expect(res.steps[2].error).toContain("monthly AI budget");
  });

  it("gives event triggers sample data, using filter values and the previewer's latest source", async () => {
    const t = await sampleTrigger({ type: "event", event: "source.synced", filters: [{ field: "status", operator: "equals", value: "partial" }] }, actor);
    expect(t).toMatchObject({ sourceId: "11111111-1111-1111-1111-111111111111", added: 3, status: "partial", preview: true });
  });
});

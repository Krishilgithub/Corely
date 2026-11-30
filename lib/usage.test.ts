import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "./test-utils";
import { allowsOptionalCalls, canSeeSpend, readMonthlyBudget, startOfMonthUtc } from "./usage";

describe("budget helpers", () => {
  it("reads only positive numeric budgets", () => {
    expect(readMonthlyBudget({ llmMonthlyBudgetUsd: 25 })).toBe(25);
    expect(readMonthlyBudget({ llmMonthlyBudgetUsd: "12.5" })).toBe(12.5);
    expect(readMonthlyBudget({ llmMonthlyBudgetUsd: 0 })).toBeNull();
    expect(readMonthlyBudget({ llmMonthlyBudgetUsd: -1 })).toBeNull();
    expect(readMonthlyBudget({ llmMonthlyBudgetUsd: "abc" })).toBeNull();
    expect(readMonthlyBudget({})).toBeNull();
    expect(readMonthlyBudget(null)).toBeNull();
    expect(readMonthlyBudget([])).toBeNull();
  });

  it("starts the month in UTC", () => {
    expect(startOfMonthUtc(new Date("2026-11-29T23:30:00-05:00")).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(startOfMonthUtc(new Date("2026-12-01T00:00:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("skips optional calls near the budget", () => {
    expect(allowsOptionalCalls({ allowed: true, usedFraction: null })).toBe(true);
    expect(allowsOptionalCalls({ allowed: true, usedFraction: 0.5 })).toBe(true);
    expect(allowsOptionalCalls({ allowed: true, usedFraction: 0.95 })).toBe(false);
    expect(allowsOptionalCalls({ allowed: false, usedFraction: 1.2 })).toBe(false);
  });

  it("shows spend to billing/settings managers only (role permissions, not users.role)", () => {
    expect(canSeeSpend({ workspaceRole: { permissions: ["billing:manage"] } })).toBe(true);
    expect(canSeeSpend({ workspaceRole: { permissions: ["settings:manage"] } })).toBe(true);
    expect(canSeeSpend({ workspaceRole: { permissions: ["sources:read"] } })).toBe(false);
    expect(canSeeSpend({ workspaceRole: null })).toBe(false);
    expect(canSeeSpend({ role: "admin", workspaceRole: null } as { workspaceRole: null })).toBe(false);
  });
});

describeDb("usage recording and budgets (DB)", async () => {
  const { prisma } = await import("./db");
  const { recordLlmUsage, checkBudget, getSpendUsd, getUsageSummary } = await import("./usage");
  const tag = randomUUID().slice(0, 8);
  let workspaceId = "";
  let userId = "";

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Usage ${tag}`, slug: `usage-${tag}` } });
    workspaceId = ws.id;
    const u = await prisma.user.create({ data: { workspaceId, email: `usage-${tag}@example.test`, role: "member" } });
    userId = u.id;
  });

  beforeEach(async () => {
    await prisma.llmUsage.deleteMany({ where: { workspaceId } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: {} } });
  });

  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
  });

  it("records model, tokens (incl. cache) and computed cost", async () => {
    const r = await recordLlmUsage({
      workspaceId,
      userId,
      feature: "ask",
      model: "claude-opus-5-5",
      usage: { input_tokens: 10_000, output_tokens: 1_000, cache_read_input_tokens: 5_000, cache_creation_input_tokens: 0 },
    });
    expect(r?.costUsd).toBeCloseTo(0.04 + 0.02 + 0.001, 6);
    const rows = await prisma.llmUsage.findMany({ where: { workspaceId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId, feature: "ask", model: "claude-opus-5-5", inputTokens: 15_000, outputTokens: 1_000 });
  });

  it("does nothing without usage and never throws on a bad workspace", async () => {
    expect(await recordLlmUsage({ workspaceId, feature: "ask", model: "x", usage: null })).toBeNull();
    expect(await recordLlmUsage({ workspaceId: randomUUID(), feature: "ask", model: "claude-haiku-5-5", usage: { input_tokens: 1 } })).toBeNull();
  });

  it("no budget means unlimited", async () => {
    await recordLlmUsage({ workspaceId, feature: "ask", model: "claude-opus-5-5", usage: { input_tokens: 5_000_000 } });
    const b = await checkBudget(workspaceId);
    expect(b).toMatchObject({ allowed: true, budgetUsd: null, remainingUsd: null });
    expect(b.spentUsd).toBeCloseTo(20, 6);
  });

  it("blocks once this month's spend reaches the budget, ignoring last month", async () => {
    await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { llmMonthlyBudgetUsd: 10 } } });
    // Last month's spend does not count.
    await prisma.llmUsage.create({
      data: { workspaceId, feature: "ask", model: "claude-opus-5-5", costUsd: 500, createdAt: new Date(startOfMonthUtc().getTime() - 1000) },
    });
    await recordLlmUsage({ workspaceId, feature: "ask", model: "claude-opus-5-5", usage: { input_tokens: 1_000_000 } }); // $4
    let b = await checkBudget(workspaceId);
    expect(b).toMatchObject({ allowed: true, budgetUsd: 10 });
    expect(b.remainingUsd).toBeCloseTo(6, 6);
    expect(b.usedFraction).toBeCloseTo(0.4, 6);

    await recordLlmUsage({ workspaceId, feature: "rerank", model: "claude-opus-5-5", usage: { input_tokens: 1_500_000 } }); // $6
    b = await checkBudget(workspaceId);
    expect(b.allowed).toBe(false);
    expect(b.remainingUsd).toBe(0);
    expect(allowsOptionalCalls(b)).toBe(false);
    expect(await getSpendUsd(workspaceId)).toBeCloseTo(10, 6);
  });

  it("summarises by feature and model", async () => {
    await recordLlmUsage({ workspaceId, userId, feature: "ask", model: "claude-opus-5-5", usage: { input_tokens: 1_000, output_tokens: 100 } });
    await recordLlmUsage({ workspaceId, userId, feature: "rerank", model: "claude-haiku-5-5", usage: { input_tokens: 2_000, output_tokens: 50 } });
    await recordLlmUsage({ workspaceId, userId, feature: "ask", model: "claude-opus-5-5", usage: { input_tokens: 1_000, output_tokens: 100 } });
    const s = await getUsageSummary(workspaceId, startOfMonthUtc());
    expect(s.calls).toBe(3);
    expect(s.inputTokens).toBe(4_000);
    expect(s.outputTokens).toBe(250);
    expect(s.byFeature.map((f) => [f.feature, f.calls])).toEqual([
      ["ask", 2],
      ["rerank", 1],
    ]);
    expect(s.byModel[0].model).toBe("claude-opus-5-5");
  });
});

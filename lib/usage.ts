import { prisma } from "./db";
import { estimateCostUsd, type TokenUsage } from "./llm-models";

/**
 * LLM usage and spend (AI-08).
 *
 * Every Claude call records one LlmUsage row: model, tokens and the cost from the
 * price table in lib/llm-models.ts. A workspace can set a monthly budget in
 * `workspace.settings.llmMonthlyBudgetUsd`; with none set, spend is unlimited.
 * Budgets are per calendar month in UTC.
 */

/**
 * What an LLM call was for. "ask" = Ask Noviant in the app and /api/v1/ask; "bot" = answers posted by
 * the Slack/Teams bots (lib/bots/answer.ts), kept apart so chat-tool spend is visible on its own.
 */
export const USAGE_FEATURES = ["ask", "bot", "search", "memory", "insights", "workflow", "embedding", "rerank", "rewrite"] as const;

export type UsageFeature = (typeof USAGE_FEATURES)[number];

/** Display names for usage reports (unknown/legacy feature strings fall back to the raw value). */
export const USAGE_FEATURE_LABELS: Record<UsageFeature, string> = {
  ask: "Ask Noviant",
  bot: "Slack and Teams bots",
  search: "Search",
  memory: "Memory extraction",
  insights: "Insights",
  workflow: "Workflows",
  embedding: "Embeddings",
  rerank: "Reranking",
  rewrite: "Query rewriting",
};

export function usageFeatureLabel(feature: string): string {
  return (USAGE_FEATURE_LABELS as Record<string, string>)[feature] ?? feature;
}

export interface RecordUsageInput {
  workspaceId: string;
  userId?: string | null;
  feature: UsageFeature;
  /** The model that actually served the call (e.g. `final.model`, which differs after a fallback). */
  model: string;
  usage: TokenUsage | null | undefined;
}

/**
 * Saves one usage row. Never throws: losing a usage row must not fail the
 * user's request, so errors are logged (without any prompt content).
 */
export async function recordLlmUsage(input: RecordUsageInput): Promise<{ costUsd: number } | null> {
  if (!input.usage) return null;
  const u = input.usage;
  const costUsd = estimateCostUsd(input.model, u);
  // inputTokens counts every prompt token, cached or not; the cost reflects cache pricing.
  const inputTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  try {
    await prisma.llmUsage.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.userId ?? null,
        feature: input.feature,
        model: input.model,
        inputTokens,
        outputTokens: u.output_tokens ?? 0,
        costUsd,
      },
    });
    return { costUsd };
  } catch (err) {
    console.error("[usage] failed to record LLM usage:", err instanceof Error ? err.message : "unknown error");
    return null;
  }
}

/** First instant of the month (UTC) that `at` falls in. */
export function startOfMonthUtc(at = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** Reads a positive budget from workspace settings; anything else means "no budget". */
export function readMonthlyBudget(settings: unknown): number | null {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  const raw = (settings as Record<string, unknown>).llmMonthlyBudgetUsd;
  const value = typeof raw === "string" ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** Total LLM cost (USD) for the workspace since `since` (default: this month). */
export async function getSpendUsd(workspaceId: string, since = startOfMonthUtc()): Promise<number> {
  const agg = await prisma.llmUsage.aggregate({
    where: { workspaceId, createdAt: { gte: since } },
    _sum: { costUsd: true },
  });
  return Math.round((agg._sum.costUsd ?? 0) * 1_000_000) / 1_000_000;
}

export interface BudgetStatus {
  /** False once this month's spend has reached the budget. */
  allowed: boolean;
  /** Null when the workspace has no budget (unlimited). */
  budgetUsd: number | null;
  spentUsd: number;
  /** Null when unlimited. */
  remainingUsd: number | null;
  /** Spend as a fraction of the budget (0..1+), null when unlimited. */
  usedFraction: number | null;
  periodStart: Date;
}

/**
 * Checks the workspace's monthly LLM budget. Pass `settings` when the caller
 * already has them to save a query.
 */
export async function checkBudget(workspaceId: string, settings?: unknown): Promise<BudgetStatus> {
  const periodStart = startOfMonthUtc();
  const ws =
    settings === undefined
      ? await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } })
      : { settings };
  const budgetUsd = readMonthlyBudget(ws?.settings);
  const spentUsd = await getSpendUsd(workspaceId, periodStart);
  if (budgetUsd === null) {
    return { allowed: true, budgetUsd: null, spentUsd, remainingUsd: null, usedFraction: null, periodStart };
  }
  const remainingUsd = Math.max(0, Math.round((budgetUsd - spentUsd) * 1_000_000) / 1_000_000);
  return {
    allowed: spentUsd < budgetUsd,
    budgetUsd,
    spentUsd,
    remainingUsd,
    usedFraction: spentUsd / budgetUsd,
    periodStart,
  };
}

/**
 * Optional, nice-to-have calls (rerank, query rewrite) are skipped once a
 * budgeted workspace has used 90% of its month, so the remainder goes to answers.
 */
export function allowsOptionalCalls(status: Pick<BudgetStatus, "allowed" | "usedFraction">): boolean {
  if (!status.allowed) return false;
  return status.usedFraction === null || status.usedFraction < 0.9;
}

export interface UsageSummary {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  byFeature: { feature: string; label: string; costUsd: number; calls: number }[];
  byModel: { model: string; costUsd: number; calls: number }[];
}

const roundUsd = (n: number | null | undefined) => Math.round((n ?? 0) * 10_000) / 10_000;

/** LLM usage totals for the workspace since `since`, with feature and model breakdowns. */
export async function getUsageSummary(workspaceId: string, since: Date): Promise<UsageSummary> {
  const where = { workspaceId, createdAt: { gte: since } };
  const [totals, features, models] = await Promise.all([
    prisma.llmUsage.aggregate({ where, _sum: { costUsd: true, inputTokens: true, outputTokens: true }, _count: { _all: true } }),
    prisma.llmUsage.groupBy({ by: ["feature"], where, _sum: { costUsd: true }, _count: { _all: true } }),
    prisma.llmUsage.groupBy({ by: ["model"], where, _sum: { costUsd: true }, _count: { _all: true } }),
  ]);
  return {
    costUsd: roundUsd(totals._sum.costUsd),
    inputTokens: totals._sum.inputTokens ?? 0,
    outputTokens: totals._sum.outputTokens ?? 0,
    calls: totals._count._all,
    byFeature: features
      .map((f) => ({ feature: f.feature, label: usageFeatureLabel(f.feature), costUsd: roundUsd(f._sum.costUsd), calls: f._count._all }))
      .sort((a, b) => b.costUsd - a.costUsd),
    byModel: models
      .map((m) => ({ model: m.model, costUsd: roundUsd(m._sum.costUsd), calls: m._count._all }))
      .sort((a, b) => b.costUsd - a.costUsd),
  };
}

/**
 * Spend figures are for people who manage billing or workspace settings.
 * Permissions come only from the workspace role (ENT-27), not the legacy users.role.
 */
export function canSeeSpend(user: { workspaceRole?: { permissions: unknown } | null }): boolean {
  const perms = Array.isArray(user.workspaceRole?.permissions) ? (user.workspaceRole!.permissions as unknown[]) : [];
  return perms.includes("billing:manage") || perms.includes("settings:manage");
}

export interface SpendBreakdown {
  /** Spend per UTC day since `since`, oldest first; days with no calls are left out. */
  daily: { day: string; costUsd: number }[];
  /** The ten people who spent most since `since` (answers they asked for); null userId = background work. */
  byPerson: { userId: string | null; name: string; costUsd: number; calls: number }[];
}

/** Daily and per-person spend for the Budgets page (Settings → Budgets). Read-only. */
export async function getSpendBreakdown(workspaceId: string, since: Date): Promise<SpendBreakdown> {
  const [daily, people] = await Promise.all([
    prisma.$queryRaw<{ day: string; cost: number }[]>`
      SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COALESCE(SUM(cost_usd), 0)::float8 AS cost
      FROM llm_usage
      WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${since}
      GROUP BY 1
      ORDER BY 1`,
    prisma.llmUsage.groupBy({
      by: ["userId"],
      where: { workspaceId, createdAt: { gte: since } },
      _sum: { costUsd: true },
      _count: { _all: true },
      orderBy: { _sum: { costUsd: "desc" } },
      take: 10,
    }),
  ]);
  const ids = people.map((p) => p.userId).filter((id): id is string => Boolean(id));
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  const nameOf = new Map(users.map((u) => [u.id, u.name || u.email]));
  return {
    daily: daily.map((d) => ({ day: d.day, costUsd: roundUsd(d.cost) })),
    byPerson: people.map((p) => ({
      userId: p.userId,
      name: p.userId ? (nameOf.get(p.userId) ?? "Former member") : "Background work",
      costUsd: roundUsd(p._sum.costUsd),
      calls: p._count._all,
    })),
  };
}

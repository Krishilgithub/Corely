/**
 * Monthly cost caps for background AI work (memory extraction, insights, project summaries).
 *
 * Background jobs run without anyone watching, so they get their own cap on top of the workspace's
 * overall LLM budget (lib/usage.ts checkBudget). Caps are in US dollars per calendar month (UTC):
 *   workspace.settings.memoryMonthlyCapUsd   / env MEMORY_MONTHLY_CAP_USD   (default 25)
 *   workspace.settings.insightsMonthlyCapUsd / env INSIGHTS_MONTHLY_CAP_USD (default 10)
 * A value of 0 turns the feature off for the workspace. Memory extraction's embeddings count toward
 * the memory cap (they are recorded with feature "memory").
 */
import { prisma } from "@/lib/db";
import { hasAnthropicKey } from "@/lib/anthropic";
import { checkBudget, startOfMonthUtc } from "@/lib/usage";

export type BackgroundFeature = "memory" | "insights";

const DEFAULT_CAPS: Record<BackgroundFeature, number> = { memory: 25, insights: 10 };
const SETTING_KEY: Record<BackgroundFeature, string> = { memory: "memoryMonthlyCapUsd", insights: "insightsMonthlyCapUsd" };
const ENV_KEY: Record<BackgroundFeature, string> = { memory: "MEMORY_MONTHLY_CAP_USD", insights: "INSIGHTS_MONTHLY_CAP_USD" };

function num(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

/** The cap that applies: workspace setting, then env, then the default. */
export function featureCapUsd(feature: BackgroundFeature, settings: unknown, env: Record<string, string | undefined> = process.env): number {
  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {};
  return num(s[SETTING_KEY[feature]]) ?? num(env[ENV_KEY[feature]]) ?? DEFAULT_CAPS[feature];
}

export interface Allowance {
  allowed: boolean;
  reason: string | null;
  spentUsd: number;
  capUsd: number;
}

/** May this workspace spend more on `feature` this month? */
export async function aiAllowance(workspaceId: string, feature: BackgroundFeature): Promise<Allowance> {
  if (!hasAnthropicKey()) return { allowed: false, reason: "ANTHROPIC_API_KEY is not set", spentUsd: 0, capUsd: 0 };
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  if (!ws) return { allowed: false, reason: "workspace not found", spentUsd: 0, capUsd: 0 };
  const capUsd = featureCapUsd(feature, ws.settings);
  const agg = await prisma.llmUsage.aggregate({
    where: { workspaceId, feature, createdAt: { gte: startOfMonthUtc() } },
    _sum: { costUsd: true },
  });
  const spentUsd = Math.round((agg._sum.costUsd ?? 0) * 1e6) / 1e6;
  if (capUsd === 0) return { allowed: false, reason: `${feature} is turned off for this workspace`, spentUsd, capUsd };
  if (spentUsd >= capUsd) return { allowed: false, reason: `monthly ${feature} cap of $${capUsd} reached`, spentUsd, capUsd };
  const overall = await checkBudget(workspaceId, ws.settings);
  if (!overall.allowed) return { allowed: false, reason: "workspace LLM budget reached", spentUsd, capUsd };
  return { allowed: true, reason: null, spentUsd, capUsd };
}

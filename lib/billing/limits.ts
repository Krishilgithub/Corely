/**
 * Plan limits (ENT-26). Call sites (connect routes, uploads, invites, /api/ask) use this contract:
 *
 *   await assertWithinLimit(workspaceId, "sources");   // throws LimitExceededError when over the plan
 *
 * Routes map LimitExceededError to HTTP 402 with `err.message` (written for people) and `err.limit`.
 *
 * `amount` is how many are being added: people for "seats", sources, documents, questions, and
 * BYTES for "storage" (e.g. the extracted text length of an upload).
 *
 * What counts (lib/billing/limits.ts is the only place that decides):
 * - seats: people who can sign in: users of the workspace who aren't deactivated, plus active or
 *   invited memberships (multi-workspace members), each person once.
 * - sources: connected sources. documents: indexed documents.
 * - questions: messages people sent in Ask Noviant this calendar month (UTC). The plan's monthly AI
 *   allowance is checked here too, since every question spends it.
 * - storage: bytes of document text stored (raw content).
 *
 * A workspace whose renewal payment failed keeps working for PAST_DUE_GRACE_DAYS, then turns
 * read-only: every check fails until the payment method is fixed. See billingEnforced() for the
 * BILLING_ENFORCEMENT switch (self-hosted installs).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSpendUsd, startOfMonthUtc } from "@/lib/usage";
import { formatLimit, formatMb, PAST_DUE_GRACE_DAYS, resolvePlan, type PlanLimits, type ResolvedPlan } from "./plans";

export type LimitedResource = "seats" | "sources" | "documents" | "questions" | "storage";

export class LimitExceededError extends Error {
  readonly resource: LimitedResource;
  readonly limit: number;
  constructor(resource: LimitedResource, limit: number, message: string) {
    super(message);
    this.name = "LimitExceededError";
    this.resource = resource;
    this.limit = limit;
  }
}

export const BYTES_PER_MB = 1024 * 1024;

/**
 * BILLING_ENFORCEMENT=off switches every check off (self-hosted installs); "on" forces it on.
 * Unset: on, except under the test runner (NODE_ENV=test), so tests of other areas aren't blocked by
 * Free-plan limits on their fixtures. Billing tests set BILLING_ENFORCEMENT=on.
 */
export function billingEnforced(): boolean {
  const flag = (process.env.BILLING_ENFORCEMENT ?? "").trim().toLowerCase();
  if (flag === "off") return false;
  if (flag === "on") return true;
  return process.env.NODE_ENV !== "test";
}

type WorkspaceBillingRow = {
  id: string;
  plan: string;
  planStatus: string;
  seatLimit: number | null;
  createdAt: Date;
  currentPeriodEnd: Date | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  settings: Prisma.JsonValue;
};

const WORKSPACE_BILLING_SELECT = {
  id: true,
  plan: true,
  planStatus: true,
  seatLimit: true,
  createdAt: true,
  currentPeriodEnd: true,
  stripeCustomerId: true,
  stripeSubscriptionId: true,
  settings: true,
} as const;

async function loadWorkspace(workspaceId: string): Promise<WorkspaceBillingRow> {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: WORKSPACE_BILLING_SELECT });
  if (!ws) throw new Error("Workspace not found");
  return ws;
}

// ── Usage counts ────────────────────────────────────────────────────────────

export async function countSeats(workspaceId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
    SELECT count(*)::bigint AS n FROM (
      SELECT u.id FROM users u
       WHERE u.workspace_id = ${workspaceId}::uuid
         AND u.status <> 'deactivated'
         AND NOT EXISTS (
           SELECT 1 FROM memberships m
            WHERE m.user_id = u.id AND m.workspace_id = u.workspace_id AND m.status = 'deactivated')
      UNION
      SELECT m.user_id FROM memberships m
       WHERE m.workspace_id = ${workspaceId}::uuid AND m.status IN ('active', 'invited')
    ) people`);
  return Number(rows[0]?.n ?? 0);
}

export function countSources(workspaceId: string): Promise<number> {
  return prisma.source.count({ where: { workspaceId } });
}

export function countDocuments(workspaceId: string): Promise<number> {
  return prisma.document.count({ where: { workspaceId } });
}

export function countQuestionsThisMonth(workspaceId: string, now = new Date()): Promise<number> {
  return prisma.chatMessage.count({
    where: { sender: "user", createdAt: { gte: startOfMonthUtc(now) }, session: { workspaceId } },
  });
}

export async function storageBytes(workspaceId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ bytes: bigint | null }>>(Prisma.sql`
    SELECT coalesce(sum(octet_length(raw_content)), 0)::bigint AS bytes
      FROM documents WHERE workspace_id = ${workspaceId}::uuid`);
  return Number(rows[0]?.bytes ?? 0);
}

export interface WorkspaceUsage {
  seats: number;
  sources: number;
  documents: number;
  questionsThisMonth: number;
  storageBytes: number;
}

export async function getWorkspaceUsage(workspaceId: string): Promise<WorkspaceUsage> {
  const [seats, sources, documents, questionsThisMonth, bytes] = await Promise.all([
    countSeats(workspaceId),
    countSources(workspaceId),
    countDocuments(workspaceId),
    countQuestionsThisMonth(workspaceId),
    storageBytes(workspaceId),
  ]);
  return { seats, sources, documents, questionsThisMonth, storageBytes: bytes };
}

// ── Plan state (past due / read-only) ───────────────────────────────────────

export interface BillingState {
  resolved: ResolvedPlan;
  /** Set while a renewal payment is failing. */
  pastDue: { since: Date | null; graceEndsAt: Date | null } | null;
  /** True once the grace period is over (or Stripe gave up collecting): nothing can be added. */
  readOnly: boolean;
}

/**
 * When the current run of failed payments started: the first invoice.payment_failed recorded by
 * the webhook after the last invoice.paid (prisma/sql/032_billing.sql).
 */
async function pastDueSince(workspaceId: string): Promise<Date | null> {
  const rows = await prisma.$queryRaw<Array<{ since: Date | null }>>(Prisma.sql`
    SELECT min(f.stripe_created) AS since
      FROM billing_events f
     WHERE f.workspace_id = ${workspaceId}::uuid
       AND f.type = 'invoice.payment_failed'
       AND f.status = 'processed'
       AND f.stripe_created > coalesce((
             SELECT max(p.stripe_created) FROM billing_events p
              WHERE p.workspace_id = ${workspaceId}::uuid AND p.type = 'invoice.paid' AND p.status = 'processed'
           ), '-infinity'::timestamptz)`);
  return rows[0]?.since ?? null;
}

export async function getBillingState(ws: WorkspaceBillingRow, now = new Date()): Promise<BillingState> {
  const resolved = resolvePlan(ws, now);
  if (ws.planStatus === "unpaid") {
    return { resolved, pastDue: { since: await pastDueSince(ws.id), graceEndsAt: null }, readOnly: true };
  }
  if (ws.planStatus !== "past_due") return { resolved, pastDue: null, readOnly: false };
  const since = await pastDueSince(ws.id);
  // No recorded failure (e.g. status set by hand): don't lock anyone out on a guess.
  const graceEndsAt = since ? new Date(since.getTime() + PAST_DUE_GRACE_DAYS * 86_400_000) : null;
  return { resolved, pastDue: { since, graceEndsAt }, readOnly: graceEndsAt !== null && now >= graceEndsAt };
}

// ── The check ───────────────────────────────────────────────────────────────

const LIMIT_KEY: Record<LimitedResource, keyof PlanLimits> = {
  seats: "seats",
  sources: "sources",
  documents: "documents",
  questions: "questionsPerMonth",
  storage: "storageMb",
};

function nextStep(resolved: ResolvedPlan, resource: LimitedResource): string {
  const id = resolved.plan.id;
  if (id === "enterprise") return "Contact your Noviant account team to raise it.";
  if (id === "free" || resolved.trial) return "Upgrade in Settings → Billing to get more.";
  if (resource === "seats") return "Add seats in Settings → Billing.";
  if (id === "team") return "Add seats or move to Business in Settings → Billing.";
  return "Add seats in Settings → Billing, or contact us about Enterprise.";
}

function planLabel(resolved: ResolvedPlan): string {
  return resolved.trial?.active ? `${resolved.plan.name} trial` : `${resolved.plan.name} plan`;
}

function overLimitMessage(resolved: ResolvedPlan, resource: LimitedResource, limit: number): string {
  const label = planLabel(resolved);
  const step = nextStep(resolved, resource);
  switch (resource) {
    case "seats":
      return `Your ${label} includes ${formatLimit(limit)} ${limit === 1 ? "seat" : "seats"}, and all of them are in use. ${step}`;
    case "sources":
      return `Your ${label} allows ${formatLimit(limit)} connected ${limit === 1 ? "source" : "sources"}. Remove one or ${step.charAt(0).toLowerCase()}${step.slice(1)}`;
    case "documents":
      return `Your ${label} allows ${formatLimit(limit)} indexed documents, and this would go over. ${step}`;
    case "questions":
      return `This workspace has asked its ${formatLimit(limit)} questions for this month on the ${label}. The count resets on the 1st (UTC). ${step}`;
    case "storage":
      return `Your ${label} stores up to ${formatMb(limit)} of document text, and this would go over. ${step}`;
  }
}

/** Throws LimitExceededError if adding `amount` of `resource` would exceed the workspace's plan. */
export async function assertWithinLimit(workspaceId: string, resource: LimitedResource, amount = 1): Promise<void> {
  if (!billingEnforced()) return;
  const ws = await loadWorkspace(workspaceId);
  const state = await getBillingState(ws);

  if (state.readOnly) {
    throw new LimitExceededError(
      resource,
      0,
      "A payment for this workspace failed and the grace period has ended, so Noviant is read-only. Update the payment method in Settings → Billing to continue.",
    );
  }

  const { resolved } = state;
  const limit = resolved.limits[LIMIT_KEY[resource]];
  const add = Math.max(0, amount);

  if (limit !== null) {
    let used: number;
    let max = limit;
    switch (resource) {
      case "seats":
        used = await countSeats(workspaceId);
        break;
      case "sources":
        used = await countSources(workspaceId);
        break;
      case "documents":
        used = await countDocuments(workspaceId);
        break;
      case "questions":
        used = await countQuestionsThisMonth(workspaceId);
        break;
      case "storage":
        used = await storageBytes(workspaceId);
        max = limit * BYTES_PER_MB;
        break;
    }
    if (used + add > max) throw new LimitExceededError(resource, limit, overLimitMessage(resolved, resource, limit));
  }

  // Every question spends AI budget: stop once the plan's monthly allowance is used.
  if (resource === "questions" && resolved.limits.aiBudgetUsd !== null) {
    const spent = await getSpendUsd(workspaceId);
    if (spent >= resolved.limits.aiBudgetUsd) {
      throw new LimitExceededError(
        "questions",
        resolved.limits.aiBudgetUsd,
        `This workspace has used the ${formatLimit(resolved.limits.aiBudgetUsd, "usd")} of AI usage included in its ${planLabel(resolved)} this month. It resets on the 1st (UTC). ${nextStep(resolved, "questions")}`,
      );
    }
  }
}

// ── Summary for the Billing tab and GET /api/billing/usage ──────────────────

export interface UsageMeter {
  resource: LimitedResource | "aiSpend";
  label: string;
  used: number;
  /** Null = unlimited. */
  limit: number | null;
  unit: "count" | "mb" | "usd";
}

export interface BillingOverview {
  plan: {
    id: string;
    name: string;
    status: string;
    seats: number | null;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
    trialActive: boolean;
    pastDueSince: string | null;
    graceEndsAt: string | null;
    readOnly: boolean;
    hasSubscription: boolean;
    hasCustomer: boolean;
  };
  limits: PlanLimits;
  meters: UsageMeter[];
  enforced: boolean;
  periodStart: string;
}

/**
 * Plan, status and every meter against its limit. AI spend is included only when `includeSpend`
 * (people with billing:manage or settings:manage, as in /api/usage).
 */
export async function getBillingOverview(workspaceId: string, opts: { includeSpend: boolean }): Promise<BillingOverview> {
  const ws = await loadWorkspace(workspaceId);
  const [state, usage, spent] = await Promise.all([
    getBillingState(ws),
    getWorkspaceUsage(workspaceId),
    opts.includeSpend ? getSpendUsd(workspaceId) : Promise.resolve(null),
  ]);
  const { resolved } = state;
  const meters: UsageMeter[] = [
    { resource: "seats", label: "Seats", used: usage.seats, limit: resolved.limits.seats, unit: "count" },
    { resource: "sources", label: "Connected sources", used: usage.sources, limit: resolved.limits.sources, unit: "count" },
    { resource: "documents", label: "Indexed documents", used: usage.documents, limit: resolved.limits.documents, unit: "count" },
    { resource: "questions", label: "Questions this month", used: usage.questionsThisMonth, limit: resolved.limits.questionsPerMonth, unit: "count" },
    {
      resource: "storage",
      label: "Indexed text",
      used: Math.round((usage.storageBytes / BYTES_PER_MB) * 100) / 100,
      limit: resolved.limits.storageMb,
      unit: "mb",
    },
  ];
  if (spent !== null) {
    meters.push({ resource: "aiSpend", label: "AI usage this month", used: spent, limit: resolved.limits.aiBudgetUsd, unit: "usd" });
  }
  return {
    plan: {
      id: resolved.plan.id,
      name: resolved.plan.name,
      status: ws.planStatus,
      seats: resolved.seats,
      currentPeriodEnd: ws.currentPeriodEnd?.toISOString() ?? null,
      trialEndsAt: resolved.trial?.endsAt.toISOString() ?? null,
      trialActive: resolved.trial?.active ?? false,
      pastDueSince: state.pastDue?.since?.toISOString() ?? null,
      graceEndsAt: state.pastDue?.graceEndsAt?.toISOString() ?? null,
      readOnly: state.readOnly,
      hasSubscription: Boolean(ws.stripeSubscriptionId),
      hasCustomer: Boolean(ws.stripeCustomerId),
    },
    limits: resolved.limits,
    meters,
    enforced: billingEnforced(),
    periodStart: startOfMonthUtc().toISOString(),
  };
}

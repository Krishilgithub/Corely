/**
 * Plans and their limits (ENT-26). The single source of truth for what each plan includes:
 * limit checks (lib/billing/limits.ts), the Billing tab and the public pricing page all read
 * this file, so the numbers people see are the numbers enforced.
 *
 * Safe to import in the browser: no database, no secrets. Stripe price ids are read from env in
 * lib/billing/stripe.ts (server only).
 *
 * Limits are `null` when unlimited. Paid plans are priced per seat; the limits marked in
 * `perSeat` grow with the number of seats bought (the subscription quantity, stored in
 * Workspace.seatLimit by the Stripe webhook).
 */

export type PlanId = "free" | "team" | "business" | "enterprise";
export type BillingInterval = "month" | "year";

export interface PlanLimits {
  /** Active members (people who can sign in). */
  seats: number | null;
  /** Connected sources (tools and the upload bucket). */
  sources: number | null;
  /** Indexed documents. */
  documents: number | null;
  /** Questions asked in Ask Noviant per calendar month (UTC). */
  questionsPerMonth: number | null;
  /** Text stored from indexed documents, in MB. */
  storageMb: number | null;
  /** The most AI (LLM) spend the plan covers per calendar month, in USD. */
  aiBudgetUsd: number | null;
}

type PerSeat = Partial<Pick<PlanLimits, "documents" | "questionsPerMonth" | "storageMb" | "aiBudgetUsd">>;

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** Per seat per month, billed monthly. Null = no list price (free or custom). */
  priceMonthlyUsd: number | null;
  /** Per seat per month when billed yearly. */
  priceAnnualMonthlyUsd: number | null;
  /** Self-serve through Stripe Checkout. Enterprise is set up by sales. */
  selfServe: boolean;
  /** Fixed limits; for per-seat limits this is the value for one seat and is replaced by `perSeat`. */
  limits: PlanLimits;
  /** Limits that scale with seats bought. */
  perSeat?: PerSeat;
  /** Seats that can be bought through checkout. */
  minSeats: number;
  maxSeats: number | null;
}

/** Shared by every plan, and true today. Listed on the pricing page. */
export const INCLUDED_IN_EVERY_PLAN = [
  "every connector: Slack, Google Workspace, Microsoft 365, Notion, GitHub, Linear, Jira, Confluence, HubSpot, Salesforce, Zendesk, Intercom, WhatsApp Business, Asana, Dropbox and Box",
  "PDF and Word file upload",
  "answers with numbered citations and freshness labels",
  "roles and per-source sharing",
  "SSO (OIDC or SAML), SCIM and two-factor sign-in",
];

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    tagline: "For small teams trying Noviant on their own tools.",
    priceMonthlyUsd: 0,
    priceAnnualMonthlyUsd: 0,
    selfServe: false,
    limits: { seats: 3, sources: 5, documents: 1_000, questionsPerMonth: 300, storageMb: 250, aiBudgetUsd: 5 },
    minSeats: 1,
    maxSeats: 3,
  },
  team: {
    id: "team",
    name: "Team",
    tagline: "For teams that want Noviant across projects and people.",
    priceMonthlyUsd: 20,
    priceAnnualMonthlyUsd: 16,
    selfServe: true,
    limits: { seats: null, sources: 25, documents: 10_000, questionsPerMonth: 1_000, storageMb: 2_048, aiBudgetUsd: 8 },
    perSeat: { documents: 10_000, questionsPerMonth: 1_000, storageMb: 2_048, aiBudgetUsd: 8 },
    minSeats: 1,
    maxSeats: 100,
  },
  business: {
    id: "business",
    name: "Business",
    tagline: "For larger teams with more tools and more content.",
    priceMonthlyUsd: 40,
    priceAnnualMonthlyUsd: 32,
    selfServe: true,
    limits: { seats: null, sources: null, documents: 50_000, questionsPerMonth: 3_000, storageMb: 10_240, aiBudgetUsd: 20 },
    perSeat: { documents: 50_000, questionsPerMonth: 3_000, storageMb: 10_240, aiBudgetUsd: 20 },
    minSeats: 1,
    maxSeats: 500,
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    tagline: "For organizations that need custom limits and invoiced billing.",
    priceMonthlyUsd: null,
    priceAnnualMonthlyUsd: null,
    selfServe: false,
    // Seats come from Workspace.seatLimit (set by sales); everything else is agreed in the contract.
    limits: { seats: null, sources: null, documents: null, questionsPerMonth: null, storageMb: null, aiBudgetUsd: null },
    minSeats: 1,
    maxSeats: null,
  },
};

export const PLAN_ORDER: PlanId[] = ["free", "team", "business", "enterprise"];

/** Signup creates workspaces on plan "trial": Team limits for this long, then Free. */
export const TRIAL_DAYS = 14;
export const TRIAL_SEATS = 5;
/** After a failed renewal payment the workspace keeps working this long, then turns read-only. */
export const PAST_DUE_GRACE_DAYS = 7;

const ALIASES: Record<string, PlanId> = {
  free: "free",
  starter: "free",
  team: "team",
  growth: "team",
  pro: "team",
  business: "business",
  enterprise: "enterprise",
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_ORDER as string[]).includes(value);
}

/** Maps the free-text Workspace.plan (including legacy values) to a plan. Unknown values are Free. */
export function normalisePlanId(value: string | null | undefined): PlanId {
  return ALIASES[(value ?? "").trim().toLowerCase()] ?? "free";
}

export interface WorkspacePlanFields {
  plan: string;
  planStatus: string;
  seatLimit: number | null;
  createdAt: Date;
  currentPeriodEnd?: Date | null;
}

export interface ResolvedPlan {
  plan: Plan;
  /** Effective limits for this workspace (per-seat values multiplied out). */
  limits: PlanLimits;
  /** Seats paid for (paid plans) or allowed (free/trial/enterprise). Null = unlimited. */
  seats: number | null;
  /** "trial" while a signup trial is running. */
  trial: { endsAt: Date; active: boolean } | null;
}

function scale(plan: Plan, seats: number): PlanLimits {
  const limits = { ...plan.limits };
  for (const [key, perSeat] of Object.entries(plan.perSeat ?? {}) as Array<[keyof PerSeat, number | null | undefined]>) {
    if (perSeat === undefined) continue;
    limits[key] = perSeat === null ? null : perSeat * seats;
  }
  return limits;
}

/**
 * The plan and limits that apply to a workspace right now.
 * - plan "trial": Team limits with TRIAL_SEATS seats until TRIAL_DAYS after the workspace was created, then Free.
 * - a canceled subscription falls back to Free.
 * - Team/Business: per-seat limits use the seats bought (Workspace.seatLimit, at least minSeats).
 * - Enterprise: seats = Workspace.seatLimit (null = unlimited), everything else unlimited.
 */
export function resolvePlan(ws: WorkspacePlanFields, now = new Date()): ResolvedPlan {
  const raw = (ws.plan ?? "").trim().toLowerCase();
  if (raw === "trial") {
    const endsAt = new Date(ws.createdAt.getTime() + TRIAL_DAYS * 86_400_000);
    if (now < endsAt) {
      const team = PLANS.team;
      return { plan: team, limits: { ...scale(team, TRIAL_SEATS), seats: TRIAL_SEATS }, seats: TRIAL_SEATS, trial: { endsAt, active: true } };
    }
    const free = PLANS.free;
    return { plan: free, limits: { ...free.limits }, seats: free.limits.seats, trial: { endsAt, active: false } };
  }

  let id = normalisePlanId(raw);
  if (ws.planStatus === "canceled") id = "free";
  const plan = PLANS[id];

  if (id === "free") return { plan, limits: { ...plan.limits }, seats: plan.limits.seats, trial: null };
  if (id === "enterprise") {
    const seats = ws.seatLimit && ws.seatLimit > 0 ? ws.seatLimit : null;
    return { plan, limits: { ...plan.limits, seats }, seats, trial: null };
  }
  const seats = Math.max(plan.minSeats, ws.seatLimit ?? plan.minSeats);
  return { plan, limits: { ...scale(plan, seats), seats }, seats, trial: null };
}

/** Yearly total per seat. */
export function annualTotalUsd(plan: Plan): number | null {
  return plan.priceAnnualMonthlyUsd === null ? null : plan.priceAnnualMonthlyUsd * 12;
}

/** "1,000", or "Unlimited". */
export function formatLimit(value: number | null, unit?: "mb" | "usd"): string {
  if (value === null) return "Unlimited";
  if (unit === "mb") return formatMb(value);
  if (unit === "usd") return `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return value.toLocaleString("en-US");
}

export function formatMb(mb: number): string {
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${gb.toLocaleString("en-US", { maximumFractionDigits: gb < 10 ? 1 : 0 })} GB`;
  }
  return `${mb.toLocaleString("en-US", { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/** Lines for a plan card, generated from the limits so the pricing page can't drift from enforcement. */
export function planLimitLines(plan: Plan): string[] {
  const per = plan.perSeat ?? {};
  const line = (value: number | null, perSeatValue: number | null | undefined, noun: string, unit?: "mb" | "usd") => {
    if (perSeatValue !== undefined && perSeatValue !== null) return `${formatLimit(perSeatValue, unit)} ${noun} per seat`;
    if (value === null) return `Unlimited ${noun}`;
    return `${formatLimit(value, unit)} ${noun}`;
  };
  if (plan.id === "enterprise") {
    // SSO, SCIM and two-factor are on every plan (INCLUDED_IN_EVERY_PLAN, pricing FAQ), so they are
    // not sold as an Enterprise extra here.
    return ["Seats agreed with you", "Unlimited sources, documents and questions", "Invoiced billing"];
  }
  const lines: string[] = [];
  lines.push(plan.limits.seats === null ? `${plan.minSeats}–${plan.maxSeats ?? "∞"} seats, billed per seat` : `Up to ${plan.limits.seats} members`);
  lines.push(plan.limits.sources === null ? "Unlimited connected sources" : `Up to ${plan.limits.sources} connected sources`);
  lines.push(line(plan.limits.documents, per.documents, "indexed documents"));
  lines.push(line(plan.limits.questionsPerMonth, per.questionsPerMonth, "questions a month"));
  lines.push(line(plan.limits.storageMb, per.storageMb, "of indexed text", "mb"));
  lines.push(line(plan.limits.aiBudgetUsd, per.aiBudgetUsd, "of AI usage a month", "usd"));
  return lines;
}

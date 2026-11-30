"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, ArrowUpRight, Check, CreditCard, ExternalLink, Info, Receipt } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { ErrorState } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  PLANS,
  PLAN_ORDER,
  formatLimit,
  formatMb,
  planLimitLines,
  type BillingInterval,
  type PlanId,
  type PlanLimits,
} from "@/lib/billing/plans";
import { useAuth } from "@/app/lib/auth-context";
import { MANAGE_MEMBERS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton, formatDate } from "./shared";

interface Meter {
  resource: string;
  label: string;
  used: number;
  limit: number | null;
  unit: "count" | "mb" | "usd";
}

interface BillingData {
  plan: {
    id: PlanId;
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
  meters: Meter[];
  enforced: boolean;
  billing: {
    configured: boolean;
    checkout: Record<"team" | "business", Record<BillingInterval, boolean>>;
    canManage: boolean;
  };
}

const LIVE = new Set(["active", "trialing", "past_due", "unpaid"]);

function statusBadge(d: BillingData): { tone: StatusTone; label: string } {
  if (d.plan.readOnly) return { tone: "error", label: "Read-only" };
  if (d.plan.trialEndsAt) return d.plan.trialActive ? { tone: "info", label: "Trial" } : { tone: "neutral", label: "Trial ended" };
  switch (d.plan.status) {
    case "trialing":
      return { tone: "info", label: "Trial" };
    case "past_due":
      return { tone: "warning", label: "Payment due" };
    case "unpaid":
      return { tone: "error", label: "Unpaid" };
    case "canceled":
      return { tone: "neutral", label: "Canceled" };
    default:
      return { tone: "success", label: "Active" };
  }
}

function formatValue(value: number, unit: Meter["unit"]): string {
  if (unit === "mb") return formatMb(value);
  if (unit === "usd") return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return value.toLocaleString("en-US");
}

/**
 * Where each meter's number is listed, for people who may open that page: members (seats), the
 * source list (sources, documents and the text indexed from them), Ask Corely (questions, as on
 * Home) and Settings → AI (this month's AI spend and budget).
 */
function meterHref(resource: string, can: (permission: string) => boolean): string | undefined {
  switch (resource) {
    case "seats":
      return can(MANAGE_MEMBERS) ? "/dashboard/settings/members" : undefined;
    case "sources":
    case "storage":
      return can("sources:read") ? "/dashboard/sources" : undefined;
    case "documents":
      // The list view has an "Indexed" column per source.
      return can("sources:read") ? "/dashboard/sources?view=list" : undefined;
    case "questions":
      return "/dashboard/ask-corely";
    case "aiSpend":
      // Only sent to people who manage billing or settings, who also see the spend in Settings → AI.
      return "/dashboard/settings/ai";
    default:
      return undefined;
  }
}

function UsageMeter({ meter, href }: { meter: Meter; href?: string }) {
  const pct = meter.limit ? Math.min(100, (meter.used / meter.limit) * 100) : 0;
  const tone = !meter.limit ? "ok" : pct >= 100 ? "full" : pct >= 80 ? "near" : "ok";
  const limitText = meter.limit === null ? "Unlimited" : formatLimit(meter.limit, meter.unit === "count" ? undefined : meter.unit);
  const body = (
    <>
      <div className="settings-meter__top">
        <span className="settings-meter__label">{meter.label}</span>
        {meter.limit !== null && <span className="settings-meter__pct tabular">{Math.round(pct)}%</span>}
        {href && <ArrowUpRight className="settings-meter__go" aria-hidden="true" />}
      </div>
      <p className="settings-meter__value tabular">
        {formatValue(meter.used, meter.unit)} <span className="settings-meter__of">of {limitText}</span>
      </p>
      {meter.limit !== null && (
        <div
          className="settings-meter__track"
          role="progressbar"
          aria-label={meter.label}
          aria-valuemin={0}
          aria-valuemax={meter.limit}
          aria-valuenow={Math.min(meter.used, meter.limit)}
        >
          <div className="settings-meter__fill" style={{ width: `${Math.max(pct, meter.used > 0 ? 2 : 0)}%` }} />
        </div>
      )}
    </>
  );
  return href ? (
    <Link href={href} className={`settings-meter settings-meter--${tone} settings-meter--link`}>
      {body}
    </Link>
  ) : (
    <div className={`settings-meter settings-meter--${tone}`}>{body}</div>
  );
}

export default function BillingTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const can = (permission: string) => !authLoading && hasPermission(permission);
  const [data, setData] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [interval, setInterval_] = useState<BillingInterval>("year");
  const [seats, setSeats] = useState<Record<"team" | "business", string>>({ team: "", business: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const plansRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setLoadError(null);
    try {
      const d = await apiFetch<BillingData>("/api/billing/usage");
      setData(d);
      const inUse = d.meters.find((m) => m.resource === "seats")?.used ?? 1;
      setSeats((s) => ({ team: s.team || String(Math.max(1, inUse)), business: s.business || String(Math.max(1, inUse)) }));
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useRefreshHandler(load);

  // Coming back from Stripe Checkout.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("checkout");
    if (!result) return;
    url.searchParams.delete("checkout");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    if (result === "success") {
      toast.success("Payment received. Your plan updates in a few seconds.");
      const t1 = window.setTimeout(() => load(true), 3000);
      const t2 = window.setTimeout(() => load(true), 10000);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    if (result === "canceled") toast("Checkout canceled. Nothing was charged.");
  }, [load]);

  const openPortal = async () => {
    setBusy("portal");
    try {
      const { url } = await apiFetch<{ url: string }>("/api/billing/portal", { method: "POST" });
      window.location.assign(url);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't open billing. Try again."));
      setBusy(null);
    }
  };

  const checkout = async (plan: "team" | "business") => {
    const n = Number(seats[plan]);
    if (!Number.isInteger(n) || n < 1) {
      toast.error("Enter how many seats you need.");
      return;
    }
    setBusy(plan);
    try {
      const { url } = await apiFetch<{ url: string }>("/api/billing/checkout", { method: "POST", json: { plan, interval, seats: n } });
      window.location.assign(url);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't start checkout. Try again."));
      setBusy(null);
    }
  };

  if (loading) return <SettingsSkeleton rows={3} />;
  if (loadError || !data) {
    return (
      <div className="settings-stack">
        <SettingsSectionHead title="Billing" description="Your plan, seats and usage." />
        <ErrorState title="Couldn't load billing" message={loadError ?? undefined} onRetry={() => load()} />
      </div>
    );
  }

  const { plan, billing } = data;
  const badge = statusBadge(data);
  const subscribed = plan.hasSubscription && LIVE.has(plan.status);
  const canPortal = billing.configured && billing.canManage && plan.hasCustomer;
  const seatsInUse = data.meters.find((m) => m.resource === "seats")?.used ?? 0;

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="Billing" description="Your plan, seats and usage." />

      {!billing.configured && (
        <section className="ui-card settings-card settings-unavailable" aria-label="Billing isn't set up yet">
          <div className="settings-unavailable__body">
            <span className="settings-row-icon" aria-hidden="true"><Info size={16} /></span>
            <div className="settings-unavailable__text">
              <p className="settings-row-label">Billing isn&apos;t set up yet</p>
              <p className="settings-row-desc">
                Payments aren&apos;t connected on this Corely deployment, so plans can&apos;t be bought here yet.
                {data.enforced ? " The limits of your current plan still apply." : ""}
              </p>
            </div>
          </div>
        </section>
      )}

      {(plan.status === "past_due" || plan.status === "unpaid") && (
        <div role="alert" className="ui-error-state">
          <span className="ui-error-state__icon" aria-hidden="true"><AlertTriangle size={20} /></span>
          <div className="ui-error-state__text">
            <p className="type-heading">{plan.readOnly ? "Corely is read-only until payment goes through" : "A payment failed"}</p>
            <p className="type-subtitle">
              {plan.readOnly
                ? "Nothing new can be connected, uploaded, invited or asked. Update the payment method to continue."
                : plan.graceEndsAt
                  ? `Update the payment method before ${formatDate(plan.graceEndsAt)} to keep adding content and asking questions.`
                  : "Update the payment method to keep your plan."}
            </p>
          </div>
          {canPortal && (
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={openPortal} disabled={busy !== null}>
              Update payment
            </button>
          )}
        </div>
      )}

      {/* Current plan */}
      <section className="ui-card settings-card settings-plan-card" aria-labelledby="billing-plan">
        <div className="settings-row settings-plan-card__main">
          <div className="settings-row-left">
            <div className="ui-icon-well ui-icon-well--sm ui-icon-well--accent" aria-hidden="true"><CreditCard /></div>
            <div>
              <p className="type-eyebrow">Current plan</p>
              <div className="settings-card-title-row">
                <p className="settings-plan-card__name" id="billing-plan">{plan.name} plan</p>
                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
              </div>
              <p className="settings-row-desc">
                {plan.trialEndsAt
                  ? plan.trialActive
                    ? `Team features with ${plan.seats} seats until ${formatDate(plan.trialEndsAt)}, then the Free plan unless you upgrade.`
                    : `Your trial ended on ${formatDate(plan.trialEndsAt)}. This workspace is on the Free plan.`
                  : plan.id === "free"
                    ? "Free forever, within the limits below."
                    : `${plan.seats === null ? "Unlimited" : plan.seats} ${plan.seats === 1 ? "seat" : "seats"}${
                        plan.currentPeriodEnd ? ` · renews ${formatDate(plan.currentPeriodEnd)}` : ""
                      }`}
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            {canPortal ? (
              <button type="button" className="ui-btn ui-btn--secondary" onClick={openPortal} disabled={busy !== null}>
                {busy === "portal" ? "Opening…" : "Manage billing"} <ExternalLink size={14} aria-hidden="true" />
              </button>
            ) : !subscribed && plan.id !== "enterprise" ? (
              <button
                type="button"
                className="ui-btn ui-btn--primary"
                onClick={() => plansRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                Compare plans
              </button>
            ) : null}
          </div>
        </div>
        {plan.hasCustomer && (
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><Receipt size={16} /></div>
              <div>
                <p className="settings-row-label">Invoices and payment method</p>
                <p className="settings-row-desc">Download invoices, update the card or billing address in the Stripe billing portal.</p>
              </div>
            </div>
            <div className="settings-row-control">
              <button type="button" className="ui-btn ui-btn--secondary" onClick={openPortal} disabled={!canPortal || busy !== null}>
                View invoices
              </button>
            </div>
          </div>
        )}
        {!billing.canManage && (
          <div className="settings-card-footer settings-card-footer--start">
            <ReadOnlyNote>Only people who manage billing can change the plan or see invoices.</ReadOnlyNote>
          </div>
        )}
      </section>

      {/* Usage */}
      <section className="ui-card settings-card" aria-labelledby="billing-usage">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <h3 className="type-heading" id="billing-usage">Usage</h3>
            <p className="type-caption">Questions and AI usage reset on the 1st of each month (UTC).</p>
          </div>
        </div>
        <div className="settings-meter-grid">
          {data.meters.map((m) => (
            <UsageMeter key={m.resource} meter={m} href={meterHref(m.resource, can)} />
          ))}
        </div>
      </section>

      {/* Plans */}
      <div ref={plansRef} className="flex flex-col gap-3 scroll-mt-20" aria-labelledby="billing-plans">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="type-heading" id="billing-plans">Plans</h3>
            <p className="type-caption">Paid plans are billed per seat. Yearly billing saves 20%.</p>
          </div>
          <SegmentedControl<BillingInterval>
            label="Billing period"
            size="sm"
            value={interval}
            onChange={setInterval_}
            segments={[
              { value: "month", label: "Monthly" },
              { value: "year", label: "Yearly" },
            ]}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PLAN_ORDER.map((id) => {
            const p = PLANS[id];
            const current = plan.id === id && !(plan.trialActive && id === "team");
            const price = interval === "year" ? p.priceAnnualMonthlyUsd : p.priceMonthlyUsd;
            const selfServe = id === "team" || id === "business";
            const available = selfServe && billing.checkout[id][interval];
            let blockedReason: string | null = null;
            if (selfServe && !current) {
              if (!billing.configured) blockedReason = "Billing isn't set up yet.";
              else if (!available) blockedReason = `${interval === "year" ? "Yearly" : "Monthly"} billing for ${p.name} isn't set up yet.`;
              else if (subscribed) blockedReason = "Change plans in Manage billing.";
              else if (!billing.canManage) blockedReason = "Ask someone who manages billing to upgrade.";
            }
            return (
              <div
                key={id}
                className={`ui-card settings-plan-option flex min-w-0 flex-col gap-3 p-5 ${current ? "is-current" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[15px] font-semibold text-text-primary">{p.name}</p>
                  {current && <span className="ui-badge ui-badge--accent">Current</span>}
                </div>
                <p className="text-[13px] leading-5 text-text-tertiary">{p.tagline}</p>
                <p className="flex flex-wrap items-baseline gap-x-1">
                  {price === null ? (
                    <span className="text-2xl font-semibold text-text-primary">Custom</span>
                  ) : (
                    <>
                      <span className="text-2xl font-semibold tabular-nums text-text-primary">${price}</span>
                      {price > 0 && <span className="whitespace-nowrap text-[12px] text-text-tertiary">/seat/mo{interval === "year" ? ", billed yearly" : ""}</span>}
                    </>
                  )}
                </p>
                <ul className="flex flex-1 flex-col gap-2">
                  {planLimitLines(p).map((line) => (
                    <li key={line} className="flex items-start gap-2 text-[13px] leading-5 text-text-secondary">
                      <Check size={14} className="settings-plan-option__check mt-0.5 shrink-0" aria-hidden="true" />
                      {line}
                    </li>
                  ))}
                </ul>
                {selfServe && !current && !blockedReason && (
                  <div className="flex flex-col gap-2">
                    <label className="flex items-center justify-between gap-2 text-[13px] text-text-secondary">
                      Seats
                      <input
                        type="number"
                        inputMode="numeric"
                        min={Math.max(1, seatsInUse)}
                        max={p.maxSeats ?? undefined}
                        className="ui-input w-24 tabular-nums"
                        value={seats[id]}
                        onChange={(e) => setSeats((s) => ({ ...s, [id]: e.target.value }))}
                        aria-label={`Seats for ${p.name}`}
                      />
                    </label>
                    <button type="button" className="ui-btn ui-btn--primary ui-btn--block" onClick={() => checkout(id)} disabled={busy !== null}>
                      {busy === id ? "Opening checkout…" : `Choose ${p.name}`}
                    </button>
                  </div>
                )}
                {blockedReason && <p className="text-[12px] leading-4 text-text-tertiary">{blockedReason}</p>}
                {id === "enterprise" && !current && (
                  <Link href="/contact" className="ui-btn ui-btn--secondary ui-btn--block">
                    Contact sales
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

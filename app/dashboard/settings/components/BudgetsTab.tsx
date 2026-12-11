"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarDays, CircleDollarSign, Gauge, Pencil, Plus, Trash2, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useAuth } from "@/app/lib/auth-context";
import { ErrorState } from "@/components/ui/feedback";
import { Dialog } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatUsd } from "@/lib/preview/agents";
import { SAMPLE_LIMITS, SAMPLE_SPEND, forecastMonth, type LimitAction, type LimitScope, type SpendLimit } from "@/lib/preview/controls";
import { BudgetMeter } from "../../agents/components/BudgetMeter";
import { PREVIEW_NOT_SAVED, PreviewNote } from "../../agents/components/PreviewNote";
import { MANAGE_SETTINGS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";
import { SpendForecast, cumulativeByDay } from "./SpendForecast";
import "../../agents/agents.css";
import "./controls.css";

interface UsageResponse {
  llm?: {
    costUsd: number;
    calls: number;
    budgetUsd: number | null;
    remainingUsd: number | null;
    budgetReached: boolean;
    byFeature: { feature: string; label: string; costUsd: number; calls: number }[];
    daily?: { day: string; costUsd: number }[];
    byPerson?: { userId: string | null; name: string; costUsd: number; calls: number }[];
  };
}

type View = "features" | "people" | "teams" | "agents";
const SCOPE_LABEL: Record<LimitScope, string> = { workspace: "Workspace", team: "Team", person: "Person", agent: "Agent" };

function monthFacts(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    daysInMonth: new Date(Date.UTC(y, m + 1, 0)).getUTCDate(),
    daysElapsed: now.getUTCDate(),
    prefix: `${y}-${String(m + 1).padStart(2, "0")}`,
    label: now.toLocaleDateString(undefined, { month: "long", timeZone: "UTC" }),
  };
}

/** Settings → Budgets: this month's AI spend, a forecast against the budget, where spend goes, and spend limits. */
export default function BudgetsTab() {
  const { hasPermission } = useAuth();
  const canView = hasPermission("billing:manage") || hasPermission(MANAGE_SETTINGS);
  const [data, setData] = useState<UsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("features");
  const [limits, setLimits] = useState<SpendLimit[]>(SAMPLE_LIMITS);
  const [editing, setEditing] = useState<SpendLimit | "new" | null>(null);
  const month = useMemo(() => monthFacts(), []);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await apiFetch<UsageResponse>("/api/usage", { cache: "no-store" }));
    } catch (err) {
      setError(errorMessage(err, "Couldn't load spend."));
    }
  }, []);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const head = <SettingsSectionHead title="Budgets" description="What AI costs this month, where it goes, and the limits that keep it predictable." />;

  if (!canView) {
    return (
      <div className="settings-stack">
        {head}
        <ReadOnlyNote>Only people who manage billing or workspace settings can see spend.</ReadOnlyNote>
      </div>
    );
  }
  if (error) {
    return (
      <div className="settings-stack">
        {head}
        <ErrorState title="Couldn't load spend" message={error} onRetry={() => void load()} />
      </div>
    );
  }
  if (!data) return <SettingsSkeleton rows={3} />;

  const llm = data.llm;
  const spent = llm?.costUsd ?? 0;
  const budget = llm?.budgetUsd ?? null;
  const forecast = forecastMonth(spent, month.daysElapsed, month.daysInMonth);
  const over = budget !== null && forecast !== null && forecast > budget;
  const cumulative = cumulativeByDay(llm?.daily ?? [], month.daysElapsed, month.prefix);

  const rows =
    view === "features"
      ? (llm?.byFeature ?? []).map((f) => ({ name: f.label, detail: `${f.calls.toLocaleString()} calls`, spentUsd: f.costUsd }))
      : view === "people"
        ? (llm?.byPerson ?? []).map((p) => ({ name: p.name, detail: `${p.calls.toLocaleString()} calls`, spentUsd: p.costUsd }))
        : SAMPLE_SPEND[view];
  const maxRow = Math.max(0.0001, ...rows.map((r) => r.spentUsd));
  const sample = view === "teams" || view === "agents";

  const saveLimit = (limit: SpendLimit) => {
    setLimits((list) => (list.some((l) => l.id === limit.id) ? list.map((l) => (l.id === limit.id ? limit : l)) : [...list, limit]));
    setEditing(null);
    toast.success(`Limit for ${limit.name} saved`, { description: PREVIEW_NOT_SAVED });
  };

  return (
    <div className="settings-stack">
      {head}
      <PreviewNote>
        Spend this month, the daily chart, and spend by feature and person are your real figures. Team and agent spend and the extra limits are samples and aren&apos;t saved yet.
      </PreviewNote>

      <div className="db-stats-grid">
        <StatTile icon={<CircleDollarSign />} well="neutral" label="Spent this month" value={formatUsd(spent)} note={`${(llm?.calls ?? 0).toLocaleString()} AI calls since ${month.label} 1`} />
        <StatTile
          icon={<Gauge />}
          well={llm?.budgetReached ? "warning" : "neutral"}
          label="Workspace budget"
          value={budget === null ? "None" : formatUsd(budget, 0)}
          note={budget === null ? "Unlimited. Set one in AI settings" : llm?.budgetReached ? "Reached. Answers are paused" : `${formatUsd(llm?.remainingUsd ?? 0)} left`}
          noteTone={llm?.budgetReached ? "error" : "neutral"}
          href="/dashboard/settings/ai"
        />
        <StatTile
          icon={<TrendingUp />}
          well={over ? "warning" : "neutral"}
          label="Forecast for the month"
          value={forecast === null ? "–" : formatUsd(forecast, 0)}
          note={over ? `Projected to go over by ${formatUsd(forecast! - budget!, 0)}` : budget !== null ? "Within budget at this rate" : "At this month's daily rate"}
          noteTone={over ? "warning" : budget !== null ? "success" : "neutral"}
        />
        <StatTile icon={<CalendarDays />} well="neutral" label="Days left" value={month.daysInMonth - month.daysElapsed} note={`Resets on the 1st (UTC)`} />
      </div>

      <section className="ui-card settings-card bud-card" aria-labelledby="bud-chart-title">
        <header className="bud-card__head">
          <div>
            <p id="bud-chart-title" className="settings-row-label">
              Spend in {month.label}
            </p>
            <p className="settings-row-desc">Running total by day, with a dashed forecast to the end of the month at the current daily rate.</p>
          </div>
          {over ? <StatusBadge tone="warning" dot>Projected over budget</StatusBadge> : budget !== null ? <StatusBadge tone="success" dot>On track</StatusBadge> : null}
        </header>
        <SpendForecast cumulative={cumulative} daysInMonth={month.daysInMonth} forecastUsd={forecast} budgetUsd={budget} monthLabel={month.label} />
      </section>

      <section className="ui-card settings-card bud-card" aria-labelledby="bud-where-title">
        <header className="bud-card__head">
          <div>
            <p id="bud-where-title" className="settings-row-label">
              Where spend goes
            </p>
            <p className="settings-row-desc">{sample ? "Sample figures: per-team and per-agent spend arrive with agents." : "This month, highest first."}</p>
          </div>
          <SegmentedControl
            size="sm"
            label="Group spend by"
            value={view}
            onChange={setView}
            segments={[
              { value: "features", label: "Features" },
              { value: "people", label: "People" },
              { value: "teams", label: "Teams" },
              { value: "agents", label: "Agents" },
            ]}
          />
        </header>
        {rows.length === 0 ? (
          <p className="bud-empty">No AI spend yet this month.</p>
        ) : (
          <ul className="bud-bars">
            {rows.map((r) => (
              <li key={r.name} className="bud-bar">
                <span className="bud-bar__name">
                  {r.name}
                  <span className="agx-muted">{r.detail}</span>
                </span>
                <span className="bud-bar__track" aria-hidden="true">
                  <span style={{ width: `${Math.max(2, Math.round((r.spentUsd / maxRow) * 100))}%` }} data-sample={sample || undefined} />
                </span>
                <span className="bud-bar__value tabular">{formatUsd(r.spentUsd)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ui-card settings-card bud-card bud-limits" aria-labelledby="bud-limits-title">
        <header className="bud-card__head">
          <div>
            <p id="bud-limits-title" className="settings-row-label">
              Spend limits
            </p>
            <p className="settings-row-desc">Each limit warns its owner first, then notifies admins or stops new runs and answers until next month.</p>
          </div>
          <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => setEditing("new")}>
            <Plus size={14} aria-hidden="true" /> Add a limit
          </button>
        </header>
        <div className="settings-table-scroll">
          <table className="ui-table settings-table bud-table">
            <thead>
              <tr>
                <th scope="col">Applies to</th>
                <th scope="col">Spent of limit</th>
                <th scope="col" className="bud-col-warn">Warn at</th>
                <th scope="col">At the limit</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <span className="settings-table-strong">Whole workspace</span>
                  <span className="agx-cell-sub">Workspace · real</span>
                </td>
                <td>{budget === null ? <span className="agx-muted">No limit</span> : <BudgetMeter compact spentUsd={spent} budgetUsd={budget} />}</td>
                <td className="bud-col-warn tabular">90%</td>
                <td>Pause answers and agents</td>
                <td className="bud-col-actions">
                  <Link href="/dashboard/settings/ai" className="ui-btn ui-btn--ghost ui-btn--sm">
                    Change
                  </Link>
                </td>
              </tr>
              {limits.map((l) => (
                <tr key={l.id}>
                  <td>
                    <span className="settings-table-strong">{l.name}</span>
                    <span className="agx-cell-sub">{SCOPE_LABEL[l.scope]} · sample</span>
                  </td>
                  <td>
                    <BudgetMeter compact spentUsd={l.spentUsd} budgetUsd={l.monthlyUsd} />
                  </td>
                  <td className="bud-col-warn tabular">{l.warnAt}%</td>
                  <td>{l.action === "stop" ? "Stop new runs" : "Notify admins"}</td>
                  <td className="bud-col-actions">
                    <div className="settings-table-actions">
                      <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label={`Edit the limit for ${l.name}`} title="Edit" onClick={() => setEditing(l)}>
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm"
                        aria-label={`Remove the limit for ${l.name}`}
                        title="Remove"
                        onClick={() => {
                          setLimits((list) => list.filter((x) => x.id !== l.id));
                          toast(`Limit for ${l.name} removed`, { description: PREVIEW_NOT_SAVED });
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {editing && <LimitDialog limit={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSave={saveLimit} />}
    </div>
  );
}

function LimitDialog({ limit, onClose, onSave }: { limit: SpendLimit | null; onClose: () => void; onSave: (l: SpendLimit) => void }) {
  const [scope, setScope] = useState<LimitScope>(limit?.scope ?? "team");
  const [name, setName] = useState(limit?.name ?? "");
  const [amount, setAmount] = useState(String(limit?.monthlyUsd ?? 100));
  const [warnAt, setWarnAt] = useState(String(limit?.warnAt ?? 80));
  const [action, setAction] = useState<LimitAction>(limit?.action ?? "notify");
  const valid = name.trim().length > 0 && Number(amount) > 0 && Number(warnAt) > 0 && Number(warnAt) <= 100;

  return (
    <Dialog
      open
      onClose={onClose}
      title={limit ? `Edit the limit for ${limit.name}` : "Add a spend limit"}
      description="Limits count AI spend from the 1st of each month (UTC)."
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            disabled={!valid}
            onClick={() =>
              onSave({
                id: limit?.id ?? `l-${Date.now()}`,
                scope,
                name: name.trim(),
                monthlyUsd: Number(amount),
                spentUsd: limit?.spentUsd ?? 0,
                warnAt: Number(warnAt),
                action,
              })
            }
          >
            Save limit
          </button>
        </>
      }
    >
      <div className="bud-form">
        <div className="bud-form__row">
          <span className="settings-row-label">Applies to</span>
          <SegmentedControl
            size="sm"
            label="Applies to"
            value={scope}
            onChange={setScope}
            segments={(["team", "person", "agent"] as LimitScope[]).map((s) => ({ value: s, label: SCOPE_LABEL[s] }))}
          />
        </div>
        <label className="bud-form__row">
          <span className="settings-row-label">{SCOPE_LABEL[scope]} name</span>
          <input className="ui-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={scope === "team" ? "Support" : scope === "agent" ? "Refund requests" : "Everyone, each"} />
        </label>
        <div className="bud-form__pair">
          <label className="bud-form__row">
            <span className="settings-row-label">Monthly limit (USD)</span>
            <input className="ui-input" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="bud-form__row">
            <span className="settings-row-label">Warn at (%)</span>
            <input className="ui-input" type="number" min={1} max={100} value={warnAt} onChange={(e) => setWarnAt(e.target.value)} />
          </label>
        </div>
        <fieldset className="bud-form__row bud-form__radios">
          <legend className="settings-row-label">At the limit</legend>
          <label className="settings-checkbox">
            <input type="radio" name="bud-action" checked={action === "notify"} onChange={() => setAction("notify")} />
            <span>Notify admins and keep running</span>
          </label>
          <label className="settings-checkbox">
            <input type="radio" name="bud-action" checked={action === "stop"} onChange={() => setAction("stop")} />
            <span>Stop new runs and answers until next month</span>
          </label>
        </fieldset>
      </div>
    </Dialog>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Bot, CircleDollarSign, Clock3, Moon, PauseCircle, PlayCircle, Workflow } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { MoreMenu } from "@/components/ui/more-menu";
import { Switch } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { SAMPLE_AGENTS, formatUsd, minsAgoToIso } from "@/lib/preview/agents";
import { formatTimeAgo } from "../components/time-ago";
import type { WorkflowItem, WorkflowPermissionsInfo } from "../workflows/components/types";
import { stepProvider } from "../workflows/components/icons";
import { LogoRow } from "../agents/components/ToolModes";
import { PREVIEW_NOT_SAVED, PreviewNote } from "../agents/components/PreviewNote";
import { agentConnectors } from "../agents/components/AgentsList";

type Kind = "agent" | "automation";
type State = "live" | "paused" | "draft";

export interface CatalogueRow {
  key: string;
  kind: Kind;
  id: string;
  name: string;
  description: string;
  owner: string | null;
  audience: string;
  tools: string[];
  runs30d: number;
  failed30d: number;
  /** Null when cost isn't tracked per item yet (automations today). */
  costUsd: number | null;
  minutesSaved30d: number;
  lastRunAt: string | null;
  state: State;
  href: string;
}

/** Tools an automation touches, as connector types (built-in steps such as corely.ask are left out). */
const PROVIDER_TO_CONNECTOR: Record<string, string | null> = {
  corely: null,
  condition: null,
  http: null,
  email: "gmail",
  outlook: "microsoft_365",
  teams: "microsoft_365",
};

export function automationTools(wf: Pick<WorkflowItem, "definition">): string[] {
  const out = new Set<string>();
  for (const s of wf.definition.steps) {
    const p = stepProvider(s.type);
    const c = p in PROVIDER_TO_CONNECTOR ? PROVIDER_TO_CONNECTOR[p] : p;
    if (c) out.add(c);
  }
  return Array.from(out);
}

export function automationRow(wf: WorkflowItem): CatalogueRow {
  return {
    key: `automation-${wf.id}`,
    kind: "automation",
    id: wf.id,
    name: wf.title,
    description: wf.desc || `${wf.definition.steps.length} step${wf.definition.steps.length === 1 ? "" : "s"} · ${wf.triggerSummary}`,
    owner: wf.ownerId ? wf.ownerName : null,
    audience: "Runs as its owner",
    tools: automationTools(wf),
    runs30d: wf.stats.runs,
    failed30d: wf.stats.failed,
    costUsd: null,
    minutesSaved30d: wf.stats.minutesSaved,
    lastRunAt: wf.lastRunAt,
    state: wf.enabled ? "live" : "paused",
    href: `/dashboard/workflows?workflow=${wf.id}`,
  };
}

const AGENT_ROWS: CatalogueRow[] = SAMPLE_AGENTS.map((a) => ({
  key: `agent-${a.id}`,
  kind: "agent",
  id: a.id,
  name: a.name,
  description: a.job,
  owner: a.owner,
  audience: a.audience,
  tools: agentConnectors(a),
  runs30d: a.runs30d,
  failed30d: a.runs30d - a.succeeded30d,
  costUsd: a.spentUsd,
  minutesSaved30d: a.minutesSaved30d,
  lastRunAt: a.lastRunMinsAgo === null ? null : minsAgoToIso(a.lastRunMinsAgo),
  state: a.status,
  href: `/dashboard/agents/${a.id}`,
}));

export const isIdle = (r: Pick<CatalogueRow, "state" | "runs30d">) => r.state === "live" && r.runs30d === 0;

function hours(minutes: number): string {
  const h = minutes / 60;
  return h >= 10 ? `${Math.round(h)}` : h.toFixed(1);
}

/** Catalogue: every agent and automation in the workspace, who owns it, what it touches, what it costs, and a switch to pause it. */
export default function Catalogue() {
  const confirm = useConfirm();
  const [automations, setAutomations] = useState<WorkflowItem[] | null>(null);
  const [perms, setPerms] = useState<WorkflowPermissionsInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<Record<string, State>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<"" | Kind>("");
  const [state, setState] = useState<"" | State | "idle">("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await apiFetch<{ workflows: WorkflowItem[]; permissions: WorkflowPermissionsInfo }>("/api/workflows", { cache: "no-store" });
      setAutomations(data.workflows);
      setPerms(data.permissions);
      setLoadError(null);
    } catch (err) {
      setAutomations([]);
      setLoadError(errorMessage(err, "Couldn't load automations."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo<CatalogueRow[]>(() => {
    const agents = AGENT_ROWS.map((r) => ({ ...r, state: agentState[r.id] ?? r.state }));
    return [...agents, ...(automations ?? []).map(automationRow)].sort((a, b) => a.name.localeCompare(b.name));
  }, [automations, agentState]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!kind || r.kind === kind) &&
        (!state || (state === "idle" ? isIdle(r) : r.state === state)) &&
        (!q || `${r.name} ${r.description} ${r.owner ?? ""}`.toLowerCase().includes(q)),
    );
  }, [rows, kind, state, query]);

  const live = rows.filter((r) => r.state === "live").length;
  const paused = rows.filter((r) => r.state === "paused").length;
  const idle = rows.filter(isIdle).length;
  const cost = rows.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const minutes = rows.reduce((n, r) => n + r.minutesSaved30d, 0);

  const setAutomationEnabled = async (row: CatalogueRow, enabled: boolean) => {
    setBusy(row.key);
    try {
      const { workflow } = await apiFetch<{ workflow: WorkflowItem }>(`/api/workflows/${row.id}`, { method: "PATCH", json: { enabled } });
      setAutomations((list) => (list ?? []).map((w) => (w.id === workflow.id ? workflow : w)));
      toast.success(enabled ? `${row.name} is on` : `${row.name} is off`);
    } catch (err) {
      toast.error(`Couldn't change ${row.name}`, { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (row: CatalogueRow, on: boolean) => {
    if (row.kind === "agent") {
      setAgentState((s) => ({ ...s, [row.id]: on ? "live" : "paused" }));
      toast.success(on ? `${row.name} is live again` : `${row.name} paused`, { description: PREVIEW_NOT_SAVED });
      return;
    }
    if (!on && row.runs30d > 0) {
      const ok = await confirm({
        title: `Turn off ${row.name}?`,
        description: "It stops running on its schedule and events until someone turns it on again. Runs already started finish.",
        confirmLabel: "Turn off",
      });
      if (!ok) return;
    }
    await setAutomationEnabled(row, on);
  };

  const pauseEverything = async () => {
    const liveAutomations = rows.filter((r) => r.kind === "automation" && r.state === "live");
    const liveAgents = rows.filter((r) => r.kind === "agent" && r.state === "live");
    const ok = await confirm({
      title: "Pause everything?",
      description: `This turns off ${liveAutomations.length} automation${liveAutomations.length === 1 ? "" : "s"} and pauses ${liveAgents.length} agent${liveAgents.length === 1 ? "" : "s"}. Nothing runs until each one is turned back on. Use it when something is going wrong.`,
      confirmLabel: "Pause everything",
      tone: "danger",
    });
    if (!ok) return;
    setAgentState((s) => ({ ...s, ...Object.fromEntries(liveAgents.map((r) => [r.id, "paused" as State])) }));
    for (const r of liveAutomations) await setAutomationEnabled(r, false);
    toast.success("Everything is paused", { description: liveAgents.length ? "Agents are paused in this preview only." : undefined });
  };

  const canManage = perms?.manage ?? false;

  return (
    <div className="agx cat">
      <PageHeader
        title="Catalogue"
        description="Everything that runs in this workspace, in one place: who owns it, who it's live for, which tools it touches, what it costs and what it saves."
        actions={
          <>
            <MoreMenu
              label="More catalogue actions"
              items={[
                { label: "Pause everything", danger: true, icon: <PauseCircle size={16} />, disabled: live === 0, onSelect: () => void pauseEverything() },
                { kind: "divider" },
                { label: "Spend limits", href: "/dashboard/settings/budgets" },
                { label: "Guardrails", href: "/dashboard/settings/guardrails" },
              ]}
            />
            <Link href="/dashboard/agents/new" className="ui-btn ui-btn--primary">
              <Bot size={16} aria-hidden="true" /> New agent
            </Link>
          </>
        }
      />

      <PreviewNote>
        Automations here are your real ones, and switching one off turns it off. Agents are samples from a fictional company and their switches aren&apos;t saved yet.
      </PreviewNote>

      <div className="agx-kpis agx-kpis--5" aria-label="Catalogue at a glance">
        <StatTile icon={<PlayCircle />} well="neutral" label="Live" value={live} note={`of ${rows.length} agents and automations`} />
        <StatTile icon={<PauseCircle />} well={paused ? "warning" : "neutral"} label="Paused" value={paused} note={paused ? "Switched off for now" : "Nothing paused"} noteTone={paused ? "warning" : "neutral"} />
        <StatTile icon={<Moon />} well="neutral" label="Idle" value={idle} note={idle ? "Live, but no runs in 30 days" : "Everything live has run"} noteTone={idle ? "warning" : "neutral"} />
        <StatTile icon={<CircleDollarSign />} well="neutral" label="AI cost this month" value={formatUsd(cost, 0)} note="Agents; automations aren't split out yet" href="/dashboard/settings/budgets" />
        <StatTile icon={<Clock3 />} well="neutral" label="Time saved" value={hours(minutes)} unit="h" note="Last 30 days, estimated per run" />
      </div>

      <div className="ui-card agx-table-card">
        <FilterToolbar
          className="agx-toolbar"
          search={{ value: query, onChange: setQuery, placeholder: "Search by name, job or owner" }}
          filters={[
            {
              id: "kind",
              label: "Type",
              options: [
                { value: "agent", label: "Agents", count: rows.filter((r) => r.kind === "agent").length },
                { value: "automation", label: "Automations", count: rows.filter((r) => r.kind === "automation").length },
              ],
              value: kind,
              onChange: (v) => setKind(v as "" | Kind),
            },
            {
              id: "state",
              label: "Status",
              options: [
                { value: "live", label: "Live", count: live },
                { value: "paused", label: "Paused", count: paused },
                { value: "draft", label: "Draft", count: rows.filter((r) => r.state === "draft").length },
                { value: "idle", label: "Idle 30 days", count: idle },
              ],
              value: state,
              onChange: (v) => setState(v as "" | State | "idle"),
            },
          ]}
        />
        {loadError && <p className="cat-note">{loadError} Showing agents only.</p>}

        {shown.length === 0 ? (
          <EmptyState compact icon={<Workflow />} title="Nothing matches" description="Try another type or status, or clear the search." />
        ) : (
          <div className="ui-table-wrap agx-table-wrap">
            <table className="ui-table agx-table cat-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col" className="agx-col-owner">Owner</th>
                  <th scope="col" className="cat-col-audience">Live for</th>
                  <th scope="col" className="agx-col-tools">Tools</th>
                  <th scope="col" className="agx-col-runs">Runs, 30 days</th>
                  <th scope="col" className="cat-col-cost">Cost this month</th>
                  <th scope="col" className="cat-col-saved">Saved, 30 days</th>
                  <th scope="col" className="cat-col-on">On</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} className="cat-row" data-state={r.state}>
                    <td className="agx-col-main">
                      <span className="cat-kind" data-kind={r.kind}>
                        {r.kind === "agent" ? <Bot size={12} aria-hidden="true" /> : <Workflow size={12} aria-hidden="true" />}
                        {r.kind === "agent" ? "Agent" : "Automation"}
                      </span>
                      <Link href={r.href} className="agx-name">
                        {r.name}
                      </Link>
                      <span className="agx-job">{r.description}</span>
                    </td>
                    <td className="agx-col-owner">
                      {r.owner ? <span className="agx-cell-text">{r.owner}</span> : <StatusBadge tone="warning">Needs an owner</StatusBadge>}
                    </td>
                    <td className="cat-col-audience">
                      <span className="agx-cell-text cat-muted-text">{r.audience}</span>
                    </td>
                    <td className="agx-col-tools">{r.tools.length ? <LogoRow types={r.tools} /> : <span className="agx-cell-sub">Noviant only</span>}</td>
                    <td className="agx-col-runs">
                      <span className="agx-cell-text tabular">{r.runs30d.toLocaleString()}</span>
                      <span className="agx-cell-sub">
                        {isIdle(r) ? (
                          <StatusBadge tone="warning">Idle 30 days</StatusBadge>
                        ) : r.lastRunAt ? (
                          `${r.failed30d ? `${r.failed30d} failed · ` : ""}${formatTimeAgo(r.lastRunAt)}`
                        ) : (
                          "Never run"
                        )}
                      </span>
                    </td>
                    <td className="cat-col-cost tabular">{r.costUsd === null ? <span className="agx-cell-sub">Not split out</span> : formatUsd(r.costUsd)}</td>
                    <td className="cat-col-saved tabular">{r.minutesSaved30d ? `${hours(r.minutesSaved30d)} h` : <span className="agx-cell-sub">None yet</span>}</td>
                    <td className="cat-col-on">
                      {r.state === "draft" ? (
                        <span className="agx-cell-sub">Draft</span>
                      ) : (
                        <Switch
                          checked={r.state === "live"}
                          onCheckedChange={(on) => void toggle(r, on)}
                          disabled={busy === r.key || (r.kind === "automation" && !canManage)}
                          label={`${r.state === "live" ? "Pause" : "Resume"} ${r.name}`}
                        />
                      )}
                    </td>
                  </tr>
                ))}
                {automations === null && (
                  <tr aria-hidden="true">
                    <td colSpan={8} className="cat-loading">
                      Loading automations…
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bot, CheckCircle2, ChevronRight, CircleDollarSign, Pause, Play, Plus, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SAMPLE_AGENTS, STATUS_LABEL, formatUsd, minsAgoToIso, type AgentStatus, type SampleAgent } from "@/lib/preview/agents";
import { formatTimeAgo } from "../../components/time-ago";
import { BudgetMeter } from "./BudgetMeter";
import { LogoRow } from "./ToolModes";
import { PREVIEW_NOT_SAVED, PreviewNote } from "./PreviewNote";

const STATUS_TONE = { live: "success", paused: "warning", draft: "neutral" } as const;

export function agentConnectors(a: SampleAgent): string[] {
  return Array.from(new Set([...a.tools.map((t) => t.connector), ...a.sources]));
}

export function successRate(a: SampleAgent): number | null {
  return a.runs30d > 0 ? Math.round((a.succeeded30d / a.runs30d) * 100) : null;
}

/** Agents: every agent in the workspace, with what it may touch, how it runs, and what it costs. */
export default function AgentsList() {
  const router = useRouter();
  const [agents, setAgents] = useState<SampleAgent[]>(SAMPLE_AGENTS);
  const [status, setStatus] = useState<"" | AgentStatus>("");
  const [team, setTeam] = useState("");
  const [query, setQuery] = useState("");

  const teams = useMemo(() => Array.from(new Set(agents.map((a) => a.team))).sort(), [agents]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return agents.filter(
      (a) =>
        (!status || a.status === status) &&
        (!team || a.team === team) &&
        (!q || `${a.name} ${a.job} ${a.owner}`.toLowerCase().includes(q)),
    );
  }, [agents, status, team, query]);

  const live = agents.filter((a) => a.status === "live").length;
  const runs = agents.reduce((n, a) => n + a.runs30d, 0);
  const ok = agents.reduce((n, a) => n + a.succeeded30d, 0);
  const waiting = agents.reduce((n, a) => n + a.waitingApproval, 0);
  const spent = agents.reduce((n, a) => n + a.spentUsd, 0);
  const budget = agents.reduce((n, a) => n + a.budgetUsd, 0);
  const count = (s: AgentStatus) => agents.filter((a) => a.status === s).length;

  const togglePause = (a: SampleAgent) => {
    const next: AgentStatus = a.status === "live" ? "paused" : "live";
    setAgents((list) => list.map((x) => (x.id === a.id ? { ...x, status: next, pausedReason: next === "paused" ? "Paused by you" : undefined } : x)));
    toast.success(next === "paused" ? `${a.name} paused` : `${a.name} is live again`, { description: PREVIEW_NOT_SAVED });
  };

  const runNow = (a: SampleAgent) => toast.success(`${a.name} would run now`, { description: PREVIEW_NOT_SAVED });

  return (
    <div className="agx">
      <PageHeader
        title="Agents"
        description="Agents read what your teams know, decide what to do, and act in your tools within the limits you set. Anything that changes a tool can wait for a person first."
        actions={
          <Link href="/dashboard/agents/new" className="ui-btn ui-btn--primary">
            <Plus size={16} aria-hidden="true" /> New agent
          </Link>
        }
      />

      <PreviewNote>These are sample agents from a fictional company, so you can see how agents will look and behave. Pausing, running and publishing aren&apos;t saved yet.</PreviewNote>

      <div className="agx-kpis" aria-label="Agents at a glance">
        <StatTile icon={<Bot />} well="neutral" label="Live agents" value={live} note={`of ${agents.length} in this workspace`} />
        <StatTile
          icon={<CheckCircle2 />}
          well="neutral"
          label="Runs"
          value={runs}
          note={runs ? `Last 30 days · ${Math.round((ok / runs) * 100)}% succeeded` : "None in the last 30 days"}
          noteTone={runs && ok / runs < 0.9 ? "warning" : "neutral"}
        />
        <StatTile
          icon={<ShieldCheck />}
          well={waiting ? "warning" : "neutral"}
          label="Waiting for approval"
          value={waiting}
          note={waiting ? "Open Approvals to review" : "Nothing waiting"}
          noteTone={waiting ? "warning" : "neutral"}
          href="/dashboard/approvals"
        />
        <StatTile
          icon={<CircleDollarSign />}
          well="neutral"
          label="Spend this month"
          value={formatUsd(spent, 0)}
          note={`of ${formatUsd(budget, 0)} across agent budgets`}
          href="/dashboard/settings/budgets"
        />
      </div>

      <div className="ui-card agx-table-card">
        <FilterToolbar
          className="agx-toolbar"
          search={{ value: query, onChange: setQuery, placeholder: "Search agents" }}
          filters={[
            {
              id: "status",
              label: "Status",
              options: (["live", "paused", "draft"] as AgentStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s], count: count(s) })),
              value: status,
              onChange: (v) => setStatus(v as "" | AgentStatus),
            },
            {
              id: "team",
              label: "Team",
              icon: <Users size={14} />,
              options: teams.map((t) => ({ value: t, label: t })),
              value: team,
              onChange: setTeam,
            },
          ]}
        />

        {shown.length === 0 ? (
          <EmptyState
            compact
            icon={<Bot />}
            title="No agents match"
            description="Try another status or team, or clear the search."
            action={
              <button
                type="button"
                className="ui-btn ui-btn--secondary"
                onClick={() => {
                  setStatus("");
                  setTeam("");
                  setQuery("");
                }}
              >
                Clear filters
              </button>
            }
          />
        ) : (
          <div className="ui-table-wrap agx-table-wrap">
            <table className="ui-table agx-table">
              <thead>
                <tr>
                  <th scope="col">Agent</th>
                  <th scope="col" className="agx-col-tools">Works in</th>
                  <th scope="col" className="agx-col-trigger">Runs</th>
                  <th scope="col" className="agx-col-owner">Owner</th>
                  <th scope="col" className="agx-col-runs">Last 30 days</th>
                  <th scope="col" className="agx-col-spend">Spend this month</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="agx-col-actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  const rate = successRate(a);
                  return (
                    <tr key={a.id} className="agx-row" data-status={a.status} onClick={() => router.push(`/dashboard/agents/${a.id}`)}>
                      <td className="agx-col-main">
                        <Link href={`/dashboard/agents/${a.id}`} className="agx-name" onClick={(e) => e.stopPropagation()}>
                          {a.name}
                        </Link>
                        <span className="agx-job">{a.job}</span>
                      </td>
                      <td className="agx-col-tools">
                        <LogoRow types={agentConnectors(a)} />
                      </td>
                      <td className="agx-col-trigger">
                        <span className="agx-cell-text">{a.trigger.label}</span>
                      </td>
                      <td className="agx-col-owner">
                        <span className="agx-cell-text">{a.owner}</span>
                        <span className="agx-cell-sub">{a.team}</span>
                      </td>
                      <td className="agx-col-runs">
                        <span className="agx-cell-text tabular">{a.runs30d.toLocaleString()} runs</span>
                        <span className="agx-cell-sub">
                          {rate === null ? "Not run yet" : `${rate}% ok${a.lastRunMinsAgo !== null ? ` · ${formatTimeAgo(minsAgoToIso(a.lastRunMinsAgo))}` : ""}`}
                        </span>
                      </td>
                      <td className="agx-col-spend">
                        <BudgetMeter compact spentUsd={a.spentUsd} budgetUsd={a.budgetUsd} />
                      </td>
                      <td>
                        <StatusBadge tone={STATUS_TONE[a.status]} dot>
                          {STATUS_LABEL[a.status]}
                        </StatusBadge>
                        {a.waitingApproval > 0 && <span className="agx-cell-sub agx-waiting">{a.waitingApproval} to approve</span>}
                      </td>
                      <td className="agx-col-actions" onClick={(e) => e.stopPropagation()}>
                        <div className="wf-row-actions agx-row-actions">
                          {a.status !== "draft" && (
                            <>
                              <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => runNow(a)} disabled={a.status === "paused"} aria-label={`Run ${a.name} now`} title="Run now">
                                <Play size={14} />
                              </button>
                              <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => togglePause(a)} aria-label={a.status === "live" ? `Pause ${a.name}` : `Resume ${a.name}`} title={a.status === "live" ? "Pause" : "Resume"}>
                                {a.status === "live" ? <Pause size={14} /> : <Play size={14} />}
                              </button>
                            </>
                          )}
                          <Link href={`/dashboard/agents/${a.id}`} className="ui-icon-btn ui-icon-btn--sm" aria-label={`Open ${a.name}`} title="Open">
                            <ChevronRight size={14} />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

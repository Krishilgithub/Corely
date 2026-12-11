"use client";

import { useState } from "react";
import Link from "next/link";
import { Bot, CheckCircle2, CircleDollarSign, Clock3, Pause, Play, PlayCircle, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { MoreMenu } from "@/components/ui/more-menu";
import { STATUS_LABEL, TRIGGER_LABEL, findSampleAgent, formatUsd, minsAgoToIso, type AgentRun, type SampleAgent } from "@/lib/preview/agents";
import { formatTimeAgo } from "../../components/time-ago";
import { BudgetMeter } from "./BudgetMeter";
import { StepTimeline } from "./StepTimeline";
import { LogoRow, ToolModes } from "./ToolModes";
import { PREVIEW_NOT_SAVED, PreviewNote } from "./PreviewNote";
import { successRate } from "./AgentsList";

const STATUS_TONE = { live: "success", paused: "warning", draft: "neutral" } as const;
const RUN_LABEL: Record<AgentRun["status"], string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  waiting_approval: "Waiting for approval",
  running: "Running",
};
const RUN_TONE = { succeeded: "success", failed: "error", waiting_approval: "warning", running: "info" } as const;

function hours(minutes: number): string {
  const h = minutes / 60;
  return h >= 10 ? `${Math.round(h)} h` : `${h.toFixed(1)} h`;
}

/** One agent: what it is for, what it may touch, its limits, and each recent run step by step. */
export default function AgentDetail({ id }: { id: string }) {
  const found = findSampleAgent(id);
  const [agent, setAgent] = useState<SampleAgent | undefined>(found);
  const [selected, setSelected] = useState<string | null>(found?.runs[0]?.id ?? null);

  if (!agent) {
    return (
      <div className="agx">
        <PageHeader title="Agent not found" breadcrumbs={[{ label: "Agents", href: "/dashboard/agents" }, { label: "Not found" }]} />
        <div className="ui-card">
          <EmptyState icon={<Bot />} title="This agent doesn't exist" description="It may have been deleted, or the link is wrong." action={<Link href="/dashboard/agents" className="ui-btn ui-btn--secondary">Back to Agents</Link>} />
        </div>
      </div>
    );
  }

  const run = agent.runs.find((r) => r.id === selected) ?? null;
  const rate = successRate(agent);
  const live = agent.status === "live";

  const togglePause = () => {
    setAgent({ ...agent, status: live ? "paused" : "live", pausedReason: live ? "Paused by you" : undefined });
    toast.success(live ? `${agent.name} paused` : `${agent.name} is live again`, { description: PREVIEW_NOT_SAVED });
  };
  const runNow = () => toast.success(`${agent.name} would run now`, { description: PREVIEW_NOT_SAVED });
  const notSaved = (what: string) => () => toast(what, { description: PREVIEW_NOT_SAVED });

  return (
    <div className="agx">
      <PageHeader
        breadcrumbs={[{ label: "Agents", href: "/dashboard/agents" }, { label: agent.name }]}
        title={
          <span className="agx-title">
            {agent.name}
            <StatusBadge tone={STATUS_TONE[agent.status]} dot>
              {STATUS_LABEL[agent.status]}
            </StatusBadge>
          </span>
        }
        description={agent.job}
        actions={
          <>
            <MoreMenu
              label={`More actions for ${agent.name}`}
              items={[
                { label: "Edit", onSelect: notSaved("Editing opens the describe flow") },
                { label: "Duplicate", onSelect: notSaved(`Copy of ${agent.name}`) },
                { label: "Change owner", onSelect: notSaved("Change owner") },
                { kind: "divider" },
                { label: "Delete agent", danger: true, onSelect: notSaved("Delete agent") },
              ]}
            />
            {agent.status !== "draft" && (
              <button type="button" className="ui-btn ui-btn--secondary" onClick={togglePause}>
                {live ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />} {live ? "Pause" : "Resume"}
              </button>
            )}
            {agent.status === "draft" ? (
              <button type="button" className="ui-btn ui-btn--primary" onClick={notSaved("Publish")}>
                Publish
              </button>
            ) : (
              <button type="button" className="ui-btn ui-btn--primary" onClick={runNow} disabled={!live}>
                <PlayCircle size={16} aria-hidden="true" /> Run now
              </button>
            )}
          </>
        }
      />

      <PreviewNote>This is a sample agent. Runs, pausing and edits aren&apos;t saved yet.</PreviewNote>

      {agent.status === "paused" && agent.pausedReason && (
        <div className="agx-inset" data-tone="warning" role="status">
          <Pause size={16} aria-hidden="true" />
          <p>
            <strong>Paused.</strong> {agent.pausedReason}. It won&apos;t run until someone resumes it
            {agent.spentUsd >= agent.budgetUsd ? " or the budget is raised in Settings, Budgets" : ""}.
          </p>
        </div>
      )}

      <div className="agx-kpis" aria-label="This agent at a glance">
        <StatTile icon={<CheckCircle2 />} well="neutral" label="Runs" value={agent.runs30d} note={rate === null ? "Not run yet" : `Last 30 days · ${rate}% succeeded`} noteTone={rate !== null && rate < 90 ? "warning" : "neutral"} />
        <StatTile icon={<Clock3 />} well="neutral" label="Time saved" value={hours(agent.minutesSaved30d)} note="Last 30 days, estimated per run" />
        <StatTile
          icon={<ShieldCheck />}
          well={agent.waitingApproval ? "warning" : "neutral"}
          label="Waiting for approval"
          value={agent.waitingApproval}
          note={agent.waitingApproval ? "Open Approvals to review" : "Nothing waiting"}
          noteTone={agent.waitingApproval ? "warning" : "neutral"}
          href="/dashboard/approvals"
        />
        <StatTile icon={<CircleDollarSign />} well="neutral" label="Spend this month" value={formatUsd(agent.spentUsd)} note={`of a ${formatUsd(agent.budgetUsd, 0)} monthly budget`} noteTone={agent.spentUsd >= agent.budgetUsd ? "error" : agent.spentUsd >= agent.budgetUsd * 0.8 ? "warning" : "neutral"} />
      </div>

      <div className="agx-detail">
        <section className="ui-card agx-runs" aria-labelledby="agx-runs-title">
          <header className="agx-panel-head">
            <h2 id="agx-runs-title" className="agx-h2">
              Recent runs
            </h2>
            <span className="agx-muted">Every step, what it read, decided and did</span>
          </header>
          {agent.runs.length === 0 ? (
            <EmptyState
              compact
              icon={<PlayCircle />}
              title={agent.status === "draft" ? "Publish this agent to run it" : "No runs in the last 30 days"}
              description={agent.status === "draft" ? "Drafts can be tested from the describe flow without acting in any tool." : "Runs show here step by step as soon as it runs."}
            />
          ) : (
            <div className="agx-runs__body">
              <ul className="agx-runlist" aria-label="Runs">
                {agent.runs.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="agx-runitem" aria-pressed={r.id === selected} onClick={() => setSelected(r.id)}>
                      <span className="agx-runitem__top">
                        <StatusBadge tone={RUN_TONE[r.status]} dot>
                          {RUN_LABEL[r.status]}
                        </StatusBadge>
                        <span className="agx-muted">{formatTimeAgo(minsAgoToIso(r.startedMinsAgo))}</span>
                      </span>
                      <span className="agx-runitem__trigger">{r.trigger}</span>
                      <span className="agx-muted tabular">
                        {r.steps.length} steps · {r.durationSec}s · {formatUsd(r.costUsd)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="agx-runview">
                {run && (
                  <>
                    <p className="agx-runview__head">
                      <span>{run.trigger}</span>
                      <span className="agx-muted">Started {formatTimeAgo(minsAgoToIso(run.startedMinsAgo))}</span>
                    </p>
                    <StepTimeline steps={run.steps} />
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        <aside className="ui-card agx-rail" aria-label="How this agent is set up">
          <dl className="agx-facts">
            <div>
              <dt>Runs</dt>
              <dd>
                <span className="agx-fact-strong">{TRIGGER_LABEL[agent.trigger.kind]}</span>
                <span className="agx-muted">{agent.trigger.label}</span>
              </dd>
            </div>
            <div>
              <dt>Reads</dt>
              <dd>
                <LogoRow types={agent.sources} size={18} max={8} />
                <span className="agx-muted">Only what {agent.owner.split(" ")[0]} can see. Answers keep citations.</span>
              </dd>
            </div>
            <div>
              <dt>Can do</dt>
              <dd>
                <ToolModes tools={agent.tools} />
              </dd>
            </div>
            <div>
              <dt>Monthly budget</dt>
              <dd>
                <BudgetMeter spentUsd={agent.spentUsd} budgetUsd={agent.budgetUsd} />
                <span className="agx-muted">Stops new runs when reached</span>
              </dd>
            </div>
            <div>
              <dt>Live for</dt>
              <dd>{agent.audience}</dd>
            </div>
            <div>
              <dt>Owner</dt>
              <dd>
                <span>{agent.owner}</span>
                <span className="agx-muted">{agent.team}</span>
              </dd>
            </div>
          </dl>
        </aside>
      </div>
    </div>
  );
}

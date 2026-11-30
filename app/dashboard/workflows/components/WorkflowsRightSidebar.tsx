"use client";

import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { CheckCircle2, History } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge } from "@/components/ui/status-badge";
import { WorkflowIcon } from "./icons";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, type RecentRun, type WorkflowDraft } from "./types";

export interface WorkflowTemplate {
  title: string;
  desc: string;
  icon: string;
  tools: string[];
  draft: Omit<WorkflowDraft, "enabled">;
}

/** Working starting points: each opens the builder filled in (turned off until saved and switched on). */
export const TEMPLATES: WorkflowTemplate[] = [
  {
    title: "Weekly Linear digest to Slack",
    desc: "Every Monday, ask Corely what changed in Linear and post the answer to a Slack channel (after approval).",
    icon: "MessageSquare",
    tools: ["linear", "slack"],
    draft: {
      title: "Weekly Linear digest",
      desc: "Monday summary of Linear changes, posted to Slack.",
      icon: "MessageSquare",
      trigger: { type: "schedule", cron: "0 9 * * 1", timezone: "UTC" },
      steps: [
        { key: "ask", type: "corely.ask", config: { question: "What changed in our Linear issues over the last week? List the most important updates with owners.", sourceTypes: ["linear"] } },
        { key: "post_message", type: "slack.post_message", config: { channel: "#general", text: "*Weekly Linear digest*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    title: "Summarise new documents after a sync",
    desc: "When a source finishes syncing with new or changed documents, summarise them and notify you in Corely.",
    icon: "FileText",
    tools: ["notion", "google_drive"],
    draft: {
      title: "What's new after each sync",
      desc: "Summary of changed documents, sent as an in-app notification.",
      icon: "FileText",
      trigger: { type: "event", event: "source.synced", filters: [{ field: "added", operator: "greater_than", value: "0" }] },
      steps: [
        { key: "summarize", type: "corely.summarize", config: { sourceId: "{{ trigger.sourceId }}", since: "{{ trigger.startedAt }}", maxDocuments: 15 } },
        { key: "notify", type: "corely.notify", config: { to: "owner", title: "New in your sources ({{ steps.summarize.documentCount }})", message: "{{ steps.summarize.summary | truncate: 1500 }}" } },
      ],
    },
  },
  {
    title: "File a Linear issue for high-severity insights",
    desc: "When Corely raises a high-severity insight, draft a Linear issue for approval.",
    icon: "Bell",
    tools: ["linear"],
    draft: {
      title: "Insight → Linear issue",
      desc: "High-severity insights become Linear issues after approval.",
      icon: "Bell",
      trigger: { type: "event", event: "insight.created", filters: [{ field: "severity", operator: "equals", value: "high" }] },
      steps: [
        { key: "create_issue", type: "linear.create_issue", config: { team: "ENG", title: "Insight needs attention ({{ trigger.kind }})", description: "Corely raised a high-severity insight. Open /dashboard/insights for details." } },
      ],
    },
  },
  {
    title: "Email me when a workflow fails",
    desc: "When any workflow run fails, email a summary (after approval).",
    icon: "Mail",
    tools: ["gmail"],
    draft: {
      title: "Workflow failure alert",
      desc: "Email when a workflow run fails.",
      icon: "Mail",
      trigger: { type: "event", event: "workflow.completed", filters: [{ field: "status", operator: "equals", value: "failed" }] },
      steps: [{ key: "send", type: "email.send", config: { to: "", subject: "A Corely workflow failed", body: "Run {{ trigger.runId }} of workflow {{ trigger.workflowId }} failed. Open Automations in Corely for details." } }],
    },
  },
];

export default function WorkflowsRightSidebar({
  recentRuns,
  pendingApprovals,
  canManage,
  onUseTemplate,
  onOpenRun,
}: {
  recentRuns: RecentRun[];
  pendingApprovals: number;
  canManage: boolean;
  onUseTemplate: (tpl: WorkflowTemplate) => void;
  onOpenRun: (run: RecentRun) => void;
}) {
  return (
    <aside className="wf-sidebar" aria-label="Recent runs and templates">
      {pendingApprovals > 0 && (
        <Link href="/dashboard/approvals" className="ui-card wf-sidebar-card wfs-approvals press">
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>
            <strong>{pendingApprovals}</strong> action{pendingApprovals === 1 ? "" : "s"} waiting for your approval
          </span>
        </Link>
      )}

      {/* #wf-recent-runs: the "Finished runs" tile links here. */}
      <section id="wf-recent-runs" className="ui-card wf-sidebar-card wf-anchor" aria-labelledby="wf-log-title">
        <div className="wf-side-header">
          <div>
            <h2 id="wf-log-title" className="type-heading wf-side-title">Recent runs</h2>
            <p className="type-caption">Every run in this workspace, newest first.</p>
          </div>
        </div>
        {recentRuns.length === 0 ? (
          <div className="wf-activity-empty">
            <History size={16} aria-hidden="true" />
            <span>No runs yet.</span>
          </div>
        ) : (
          <ul className="wf-activity-list">
            {recentRuns.map((run) => (
              <li key={run.id} className="wf-activity-item">
                <button type="button" className="wf-activity-content wfs-run-btn" onClick={() => onOpenRun(run)}>
                  <div className="wf-min0">
                    <div className="wf-activity-title">{run.workflowTitle}</div>
                    <div className="type-caption">{run.trigger === "manual" ? "Started by hand" : run.trigger === "schedule" ? "Scheduled" : run.trigger === "event" ? "Started by an event" : run.trigger}</div>
                  </div>
                  <div className="wf-activity-meta">
                    <StatusBadge tone={RUN_STATUS_TONE[run.status]} dot>{RUN_STATUS_LABEL[run.status] ?? run.status}</StatusBadge>
                    <time className="wf-activity-time" dateTime={run.createdAt}>
                      {formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}
                    </time>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canManage && (
        <section className="ui-card wf-sidebar-card" aria-labelledby="wf-templates-title">
          <div className="wf-side-header">
            <div>
              <h2 id="wf-templates-title" className="type-heading wf-side-title">Templates</h2>
              <p className="type-caption">Start from a working example and change anything before saving.</p>
            </div>
          </div>
          <ul className="wf-template-list">
            {TEMPLATES.map((tpl) => (
              <li key={tpl.title} className="wf-template-item">
                <div className="wf-template-left">
                  <div className="wf-icon-box" aria-hidden="true">
                    <WorkflowIcon name={tpl.icon} size={18} />
                  </div>
                  <div className="wf-min0">
                    <div className="wf-template-title">{tpl.title}</div>
                    <div className="type-caption">{tpl.desc}</div>
                    <div className="wf-template-tools">
                      {tpl.tools.map((t) => (
                        <SourceLogo key={t} type={t} size={12} tileSize={20} />
                      ))}
                    </div>
                  </div>
                </div>
                <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => onUseTemplate(tpl)} aria-label={`Use template: ${tpl.title}`}>
                  Use
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

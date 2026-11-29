"use client";

import { formatDistanceToNow } from "date-fns";
import { ClipboardList } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { WorkflowIcon } from "./icons";
import type { ActivityItem, TriggerType } from "./types";

export interface WorkflowTemplate {
  title: string;
  desc: string;
  icon: string;
  /** The connected tools the template is about. Only tools Corely connects to. */
  tools: string[];
  triggerType: TriggerType;
  triggerDesc: string;
}

/**
 * Starting points for a definition. Each one only names tools Corely connects to
 * (Notion, Google Drive, Gmail, GitHub, Slack, Linear). Using a template opens the
 * form filled in; nothing runs.
 */
export const TEMPLATES: WorkflowTemplate[] = [
  {
    title: "Weekly project digest",
    desc: "Summarize a project's new decisions, risks and milestones and post them to a Slack channel.",
    icon: "MessageSquare",
    tools: ["slack"],
    triggerType: "Schedule",
    triggerDesc: "Every Monday at 9:00",
  },
  {
    title: "Triage new Linear issues",
    desc: "Find related Notion pages and Google Drive docs for a new Linear issue and add them as a comment.",
    icon: "Filter",
    tools: ["linear", "notion", "google_drive"],
    triggerType: "Event",
    triggerDesc: "When an issue is created in Linear",
  },
  {
    title: "Release notes from merged PRs",
    desc: "Draft release notes in Notion from the descriptions of merged GitHub pull requests.",
    icon: "GitPullRequest",
    tools: ["github", "notion"],
    triggerType: "Event",
    triggerDesc: "When a pull request is merged into main on GitHub",
  },
  {
    title: "Summarize long email threads",
    desc: "Save a short summary to memory when a Gmail thread about a project gets long.",
    icon: "Mail",
    tools: ["gmail"],
    triggerType: "Condition",
    triggerDesc: "When a Gmail thread has more than 10 replies",
  },
];

interface WorkflowsRightSidebarProps {
  activityLogs: ActivityItem[];
  canManage: boolean;
  onUseTemplate: (tpl: WorkflowTemplate) => void;
}

export default function WorkflowsRightSidebar({ activityLogs, canManage, onUseTemplate }: WorkflowsRightSidebarProps) {
  return (
    <aside className="wf-sidebar" aria-label="Run log and templates">
      <section className="ui-card wf-sidebar-card" aria-labelledby="wf-log-title">
        <div className="wf-side-header">
          <div>
            <h2 id="wf-log-title" className="type-heading wf-side-title">Run log</h2>
            <p className="type-caption">Manual runs people logged. Corely didn&apos;t execute these.</p>
          </div>
        </div>

        {activityLogs.length === 0 ? (
          <div className="wf-activity-empty">
            <ClipboardList size={16} aria-hidden="true" />
            <span>No runs logged yet.</span>
          </div>
        ) : (
          <ul className="wf-activity-list">
            {activityLogs.map((log) => (
              <li key={log.id} className="wf-activity-item">
                <div className="wf-activity-content">
                  <div className="wf-min0">
                    <div className="wf-activity-title">{log.workflowTitle}</div>
                    <div className="type-caption">Manual run logged</div>
                  </div>
                  <div className="wf-activity-meta">
                    <span className={`ui-badge ${log.status === "failed" ? "ui-badge--error" : "ui-badge--neutral"}`}>
                      {log.status === "failed" ? "Failed" : "Recorded"}
                    </span>
                    {log.timestamp && (
                      <time className="wf-activity-time" dateTime={log.timestamp}>
                        {formatDistanceToNow(new Date(log.timestamp), { addSuffix: true })}
                      </time>
                    )}
                  </div>
                </div>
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
              <p className="type-caption">Start a definition from an example. You can change everything before saving.</p>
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
                <button
                  type="button"
                  className="ui-btn ui-btn--secondary ui-btn--sm"
                  onClick={() => onUseTemplate(tpl)}
                  aria-label={`Use template: ${tpl.title}`}
                >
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

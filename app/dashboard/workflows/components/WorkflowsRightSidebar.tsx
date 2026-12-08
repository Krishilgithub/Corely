"use client";

import { formatDistanceToNow } from "date-fns";
import { History } from "lucide-react";
import { StatusBadge } from "@/components/ui/status-badge";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, type RecentRun } from "./types";

export default function WorkflowsRightSidebar({
  recentRuns,
  onOpenRun,
}: {
  recentRuns: RecentRun[];
  onOpenRun: (run: RecentRun) => void;
}) {
  return (
    <aside className="wf-sidebar" aria-label="Recent runs">
      {/* #wf-recent-runs: the "Runs" tile links here. */}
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

    </aside>
  );
}

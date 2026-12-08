"use client";

import { formatDistanceToNow } from "date-fns";
import { History, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import type { WorkflowItem } from "./types";

/**
 * Turned-on workflows whose latest run failed, with the reason and one-click fixes. A failing
 * automation that nobody notices is worse than none, so it sits above the list.
 */
export function FailingBanner({
  workflows,
  canRun,
  busyId,
  onOpenRun,
  onRun,
}: {
  workflows: WorkflowItem[];
  canRun: boolean;
  busyId: string | null;
  onOpenRun: (wf: WorkflowItem, runId: string) => void;
  onRun: (wf: WorkflowItem) => void;
}) {
  const failing = workflows.filter((w) => w.enabled && w.recentRuns[0]?.status === "failed");
  if (failing.length === 0) return null;
  return (
    <section className="ui-card wfx-failing" aria-labelledby="wfx-failing-title">
      <h2 id="wfx-failing-title" className="wfx-failing__title">
        <TriangleAlert size={16} aria-hidden="true" />
        {failing.length === 1 ? "1 automation needs a look" : `${failing.length} automations need a look`}
      </h2>
      <ul className="wfx-failing__list">
        {failing.map((wf) => {
          const last = wf.recentRuns[0];
          return (
            <li key={wf.id} className="wfx-failing__item">
              <div className="wf-min0">
                <div className="wfx-failing__name">
                  {wf.title} <span className="wf-cell-desc">failed {formatDistanceToNow(new Date(last.at), { addSuffix: true })}</span>
                </div>
                {last.error && <div className="wfx-failing__error">{last.error}</div>}
              </div>
              <div className="wfx-failing__actions">
                <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => onOpenRun(wf, last.id)}>
                  <History size={14} /> See why
                </button>
                {canRun && (
                  <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => onRun(wf)} disabled={busyId === wf.id || wf.definition.steps.length === 0}>
                    {busyId === wf.id ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} Run again
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

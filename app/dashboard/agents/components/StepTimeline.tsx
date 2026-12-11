import Link from "next/link";
import { AlertTriangle, BookOpen, CircleDot, ShieldCheck, Sparkles, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { SourceLogo } from "@/components/ui/source-logo";
import { formatUsd, type AgentStep, type StepKind } from "@/lib/preview/agents";

const STEP_ICON: Record<StepKind, ReactNode> = {
  read: <BookOpen size={14} aria-hidden="true" />,
  decide: <Sparkles size={14} aria-hidden="true" />,
  act: <Zap size={14} aria-hidden="true" />,
  approval: <ShieldCheck size={14} aria-hidden="true" />,
  failed: <AlertTriangle size={14} aria-hidden="true" />,
};

/** Read, decide and act steps speak for themselves through the icon; the word is for screen readers. */
const STEP_WORD: Record<StepKind, string> = {
  read: "Read",
  decide: "Decided",
  act: "Did",
  approval: "Waiting for approval",
  failed: "Failed",
};
const SHOW_WORD: Record<StepKind, boolean> = { read: false, decide: false, act: false, approval: true, failed: true };

function seconds(s: number): string {
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * One run, step by step: what the agent read, what it decided, what it did, and where it stopped
 * for a person. `mode="preview"` shows actions as "would do", for the describe flow's test run.
 */
export function StepTimeline({ steps, mode = "run", running = false }: { steps: AgentStep[]; mode?: "run" | "preview"; running?: boolean }) {
  return (
    <ol className="agx-steps" aria-label={mode === "preview" ? "Preview run" : "Run steps"}>
      {steps.map((s, i) => {
        const previewWord = mode === "preview" && (s.kind === "act" || s.kind === "approval") ? (s.kind === "act" ? "Would do" : "Would ask first") : null;
        const word = previewWord ?? STEP_WORD[s.kind];
        const showWord = previewWord !== null || SHOW_WORD[s.kind];
        return (
          <li key={i} className="agx-step" data-kind={s.kind}>
            <span className="agx-step__icon">{STEP_ICON[s.kind]}</span>
            <div className="agx-step__body">
              <p className="agx-step__title">
                {showWord ? <span className="agx-step__word">{word}</span> : <span className="sr-only">{word}: </span>}
                {showWord ? " " : ""}
                {s.title}
              </p>
              {s.detail && <p className="agx-step__detail">{s.detail}</p>}
              {s.kind === "approval" && mode === "run" && (
                <Link href="/dashboard/approvals" className="agx-step__link">
                  Open Approvals
                </Link>
              )}
            </div>
            <span className="agx-step__meta">
              {s.connector && <SourceLogo type={s.connector} size={12} tileSize={20} />}
              <span className="tabular">{seconds(s.atSec)}</span>
              {typeof s.costUsd === "number" && <span className="tabular agx-step__cost">{formatUsd(s.costUsd)}</span>}
            </span>
          </li>
        );
      })}
      {running && (
        <li className="agx-step agx-step--live" data-kind="running">
          <span className="agx-step__icon">
            <CircleDot size={14} aria-hidden="true" />
          </span>
          <div className="agx-step__body">
            <p className="agx-step__title">Working…</p>
          </div>
        </li>
      )}
    </ol>
  );
}

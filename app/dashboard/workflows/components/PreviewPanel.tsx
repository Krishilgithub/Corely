"use client";

import { forwardRef } from "react";
import { Eye, Loader2 } from "lucide-react";
import { StatusBadge } from "@/components/ui/status-badge";
import { StepGlyph } from "./icons";

export interface PreviewStepResult {
  key: string;
  type: string;
  label: string;
  status: "ran" | "would_run" | "skipped" | "failed";
  external: boolean;
  needsApproval: boolean;
  summary: string | null;
  input: Record<string, unknown> | null;
  output: unknown;
  error: string | null;
}

export type PreviewState = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "done"; steps: PreviewStepResult[] };

function badge(s: PreviewStepResult) {
  if (s.status === "ran") return <StatusBadge tone="success" dot>Ran</StatusBadge>;
  if (s.status === "failed") return <StatusBadge tone="error" dot>Failed</StatusBadge>;
  if (s.status === "skipped") return <StatusBadge tone="neutral" dot>Skipped</StatusBadge>;
  return (
    <StatusBadge tone={s.needsApproval ? "warning" : "neutral"} dot>
      {s.needsApproval ? "Would wait for approval" : "Would run"}
    </StatusBadge>
  );
}

const TEXT_OUTPUT = ["answer", "summary"] as const;

/** The main text a read step produced (an answer, a summary, a condition result). */
function outputText(s: PreviewStepResult): string | null {
  const out = s.output as Record<string, unknown> | null;
  if (!out) return null;
  for (const k of TEXT_OUTPUT) if (typeof out[k] === "string" && out[k]) return out[k] as string;
  if (s.type === "condition" && typeof out.result === "boolean") return `Came out ${out.result ? "true" : "false"}.`;
  return null;
}

/** The fields a would-do step would send, as label/value pairs (strings and lists only). */
function sentFields(s: PreviewStepResult): Array<[string, string]> {
  if (!s.input) return [];
  return Object.entries(s.input)
    .filter(([, v]) => typeof v === "string" || typeof v === "number" || (Array.isArray(v) && v.every((x) => typeof x === "string")))
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v)] as [string, string])
    .filter(([, v]) => v.trim() !== "");
}

const LABEL: Record<string, string> = { channel: "Channel", text: "Message", to: "To", subject: "Subject", body: "Body", title: "Title", message: "Message", description: "Description", content: "Content", team: "Team", url: "URL" };

/** "What would this do?": read steps ran for real, everything else shown exactly as it would be sent. */
export const PreviewPanel = forwardRef<HTMLElement, { state: PreviewState }>(function PreviewPanel({ state }, ref) {
  if (state.status === "idle") return null;
  return (
    <section ref={ref} className="wfb-section wfx-preview" aria-labelledby="wfx-preview-title" aria-live="polite">
      <h3 id="wfx-preview-title" className="wfb-section__title">
        <Eye size={16} aria-hidden="true" /> Preview
      </h3>
      {state.status === "loading" && (
        <div className="wfx-preview__loading">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Running the read steps as you. Nothing is posted or sent…
        </div>
      )}
      {state.status === "error" && <div className="wfb-alert" role="alert">{state.message}</div>}
      {state.status === "done" && (
        <>
          <p className="wf-form-hint wfx-preview__lede">Nothing was posted or sent. Steps that read ran as you; the others show exactly what they would send.</p>
          <ol className="wfx-preview__list">
            {state.steps.map((s, i) => {
              const text = outputText(s);
              const fields = s.status === "would_run" ? sentFields(s) : [];
              return (
                <li key={s.key} className="wfx-preview__step" data-status={s.status}>
                  <div className="wfx-preview__head">
                    <span className="wfb-step__num" aria-hidden="true">{i + 1}</span>
                    <StepGlyph type={s.type} size={22} />
                    <span className="wfx-preview__label">{s.label}</span>
                    {badge(s)}
                  </div>
                  {s.summary && s.status !== "ran" && <p className="wfx-preview__summary">{s.summary}</p>}
                  {text && <div className="wfx-preview__text">{text}</div>}
                  {fields.length > 0 && (
                    <dl className="wfx-preview__fields">
                      {fields.map(([k, v]) => (
                        <div key={k}>
                          <dt>{LABEL[k] ?? k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {s.error && <p className="wfx-preview__error">{s.error}</p>}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
});

"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Check, Plus, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import {
  EXAMPLE_SENTENCES,
  MODE_LABEL,
  TRIGGER_LABEL,
  draftAgentFromSentence,
  type AgentDraft,
  type AgentStep,
  type ToolMode,
} from "@/lib/preview/agents";
import { StepTimeline } from "./StepTimeline";
import { connectorName } from "./ToolModes";
import { PREVIEW_NOT_SAVED, PreviewNote } from "./PreviewNote";

type Step = "describe" | "details" | "preview";
const STEPS: Array<{ id: Step; label: string }> = [
  { id: "describe", label: "Describe" },
  { id: "details", label: "Check details" },
  { id: "preview", label: "Test and publish" },
];
const MIN_CHARS = 20;
const ADDABLE = ["slack", "gmail", "google_drive", "notion", "github", "linear", "jira", "hubspot", "salesforce", "zendesk", "intercom", "google_calendar"];

/** A test run of the draft, built locally: it reads each source, decides, then shows what it would do. */
export function previewSteps(draft: AgentDraft): AgentStep[] {
  const steps: AgentStep[] = draft.sources.map((s, i) => ({
    kind: "read",
    title: `Read recent items in ${connectorName(s)}`,
    connector: s,
    atSec: i * 4,
    costUsd: 0.02,
  }));
  let at = draft.sources.length * 4 + 6;
  steps.push({ kind: "decide", title: "Worked out what to do", detail: draft.job, atSec: at, costUsd: 0.08 });
  for (const t of draft.tools) {
    if (t.mode === "read_only") continue;
    at += 5;
    steps.push({ kind: t.mode === "approval" ? "approval" : "act", title: `${t.label} in ${connectorName(t.connector)}`, connector: t.connector, atSec: at, costUsd: 0.02 });
  }
  return steps;
}

/** Describe an agent in one sentence, answer up to three questions, check the draft, test it, publish. */
export default function NewAgent() {
  const params = useSearchParams();
  const [step, setStep] = useState<Step>("describe");
  const [sentence, setSentence] = useState(params.get("q") ?? "");
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);

  const tooShort = sentence.trim().length < MIN_CHARS;
  const steps = useMemo(() => (draft ? previewSteps(draft) : []), [draft]);
  const index = STEPS.findIndex((s) => s.id === step);

  const makeDraft = () => {
    if (tooShort) return;
    const d = draftAgentFromSentence(sentence);
    setDraft(d);
    setAnswers(Object.fromEntries(d.questions.map((q) => [q.id, q.options[0]])));
    setStep("details");
  };

  const update = (patch: Partial<AgentDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setMode = (i: number, mode: ToolMode) => update({ tools: draft!.tools.map((t, j) => (j === i ? { ...t, mode } : t)) });

  return (
    <div className="agx">
      <PageHeader
        breadcrumbs={[{ label: "Agents", href: "/dashboard/agents" }, { label: "New agent" }]}
        title="New agent"
        description="Say what it should do in one sentence. Noviant drafts the agent, asks about the cases it can't guess, and tests it before anything goes live."
      />

      <PreviewNote>The draft is built in your browser from keywords. Testing uses sample data and publishing isn&apos;t saved yet.</PreviewNote>

      <section className="ui-card agx-wizard" aria-label="New agent">
        <ol className="agx-progress" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s.id} className="agx-progress__item" data-state={i < index ? "done" : i === index ? "current" : "todo"} aria-current={i === index ? "step" : undefined}>
              <span className="agx-progress__dot">{i < index ? <Check size={12} aria-hidden="true" /> : i + 1}</span>
              {s.label}
            </li>
          ))}
        </ol>

        {step === "describe" && (
          <div className="agx-wizard__body">
            <label htmlFor="agx-sentence" className="agx-label">
              What should this agent do?
            </label>
            <textarea
              id="agx-sentence"
              className="ui-input agx-sentence"
              rows={3}
              value={sentence}
              onChange={(e) => setSentence(e.target.value)}
              placeholder="When a refund request arrives in Intercom, check the order in HubSpot and draft a reply for Support to approve."
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) makeDraft();
              }}
            />
            <p className="agx-hint">Name the tools it should use and when it should run. Noviant asks about anything it can&apos;t guess.</p>
            <div className="agx-examples" aria-label="Examples">
              {EXAMPLE_SENTENCES.map((ex) => (
                <button key={ex.team} type="button" className="agx-example" onClick={() => setSentence(ex.sentence)}>
                  <span className="agx-example__team">{ex.team}</span>
                  <span>{ex.sentence}</span>
                </button>
              ))}
            </div>
            <div className="agx-wizard__foot">
              <Link href="/dashboard/agents" className="ui-btn ui-btn--ghost">
                Cancel
              </Link>
              <button type="button" className="ui-btn ui-btn--primary" onClick={makeDraft} disabled={tooShort} title={tooShort ? `Write at least ${MIN_CHARS} characters` : undefined}>
                <Sparkles size={16} aria-hidden="true" /> Draft the agent
              </button>
            </div>
          </div>
        )}

        {step === "details" && draft && (
          <div className="agx-wizard__body">
            {draft.questions.length > 0 && (
              <div className="agx-questions">
                <p className="agx-label">A few questions first</p>
                {draft.questions.map((q) => (
                  <fieldset key={q.id} className="agx-question">
                    <legend>{q.question}</legend>
                    <div className="agx-choices">
                      {q.options.map((o) => (
                        <label key={o} className="agx-choice" data-on={answers[q.id] === o || undefined}>
                          <input type="radio" name={q.id} value={o} checked={answers[q.id] === o} onChange={() => setAnswers({ ...answers, [q.id]: o })} />
                          {o}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            )}

            <dl className="agx-form">
              <div>
                <dt>
                  <label htmlFor="agx-name">Name</label>
                </dt>
                <dd>
                  <input id="agx-name" className="ui-input" value={draft.name} onChange={(e) => update({ name: e.target.value })} />
                </dd>
              </div>
              <div>
                <dt>
                  <label htmlFor="agx-job">Job</label>
                </dt>
                <dd>
                  <textarea id="agx-job" className="ui-input" rows={2} value={draft.job} onChange={(e) => update({ job: e.target.value })} />
                </dd>
              </div>
              <div>
                <dt>Runs</dt>
                <dd>
                  <span className="agx-fact-strong">{TRIGGER_LABEL[draft.trigger.kind]}</span>
                  <span className="agx-muted">{draft.trigger.label}</span>
                </dd>
              </div>
              <div>
                <dt>Reads</dt>
                <dd>
                  <div className="agx-chips">
                    {draft.sources.map((s) => (
                      <span key={s} className="agx-chip">
                        <SourceLogo type={s} size={12} tileSize={20} />
                        {connectorName(s)}
                        <button type="button" aria-label={`Remove ${connectorName(s)}`} onClick={() => update({ sources: draft.sources.filter((x) => x !== s), tools: draft.tools.filter((t) => t.connector !== s) })}>
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                    {adding ? (
                      <select
                        className="ui-input agx-add-select"
                        autoFocus
                        aria-label="Add a source"
                        defaultValue=""
                        onBlur={() => setAdding(false)}
                        onChange={(e) => {
                          if (e.target.value) update({ sources: [...draft.sources, e.target.value] });
                          setAdding(false);
                        }}
                      >
                        <option value="" disabled>
                          Choose a tool
                        </option>
                        {ADDABLE.filter((t) => !draft.sources.includes(t)).map((t) => (
                          <option key={t} value={t}>
                            {connectorName(t)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <button type="button" className="agx-chip agx-chip--add" onClick={() => setAdding(true)}>
                        <Plus size={12} aria-hidden="true" /> Add
                      </button>
                    )}
                  </div>
                  <span className="agx-muted">It only sees what the person it runs as can see.</span>
                </dd>
              </div>
              <div>
                <dt>Can do</dt>
                <dd>
                  {draft.tools.length === 0 ? (
                    <span className="agx-muted">Nothing outside Noviant. It can only read and answer.</span>
                  ) : (
                    <ul className="agx-tools">
                      {draft.tools.map((t, i) => (
                        <li key={`${t.connector}-${t.label}`} className="agx-tools__row">
                          <SourceLogo type={t.connector} size={14} tileSize={24} />
                          <span className="agx-tools__label">
                            <span className="agx-tools__name">{connectorName(t.connector)}</span>
                            <span className="agx-tools__what">{t.label}</span>
                          </span>
                          <SegmentedControl
                            size="sm"
                            label={`What it may do in ${connectorName(t.connector)}`}
                            value={t.mode}
                            onChange={(m) => setMode(i, m)}
                            segments={(["allowed", "approval", "read_only"] as ToolMode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  <label htmlFor="agx-budget">Monthly budget</label>
                </dt>
                <dd>
                  <span className="agx-money">
                    <span aria-hidden="true">$</span>
                    <input id="agx-budget" className="ui-input" type="number" min={1} max={5000} value={draft.budgetUsd} onChange={(e) => update({ budgetUsd: Number(e.target.value) || 0 })} />
                  </span>
                  <span className="agx-muted">New runs stop when it is reached. Workspace and team limits still apply.</span>
                </dd>
              </div>
              <div>
                <dt>
                  <label htmlFor="agx-audience">Live for</label>
                </dt>
                <dd>
                  <input id="agx-audience" className="ui-input" value={draft.audience} onChange={(e) => update({ audience: e.target.value })} />
                </dd>
              </div>
            </dl>
            <div className="agx-wizard__foot">
              <button type="button" className="ui-btn ui-btn--ghost" onClick={() => setStep("describe")}>
                <ArrowLeft size={16} aria-hidden="true" /> Back
              </button>
              <button type="button" className="ui-btn ui-btn--primary" onClick={() => setStep("preview")} disabled={!draft.name.trim() || draft.sources.length === 0}>
                Test it
              </button>
            </div>
          </div>
        )}

        {step === "preview" && draft && (
          <div className="agx-wizard__body">
            <div className="agx-inset" role="status">
              <Check size={16} aria-hidden="true" />
              <p>
                <strong>Test run finished.</strong> It read recent items and stopped before acting. Nothing was sent anywhere.
              </p>
            </div>
            <div className="agx-preview-run">
              <p className="agx-runview__head">
                <span>{draft.name}</span>
                <span className="agx-muted">{draft.trigger.label}</span>
              </p>
              <StepTimeline steps={steps} mode="preview" />
            </div>
            <div className="agx-wizard__foot">
              <button type="button" className="ui-btn ui-btn--ghost" onClick={() => setStep("details")}>
                <ArrowLeft size={16} aria-hidden="true" /> Back to details
              </button>
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => toast(`${draft.name} saved as a draft`, { description: PREVIEW_NOT_SAVED })}>
                Save as draft
              </button>
              <button type="button" className="ui-btn ui-btn--primary" onClick={() => toast.success(`${draft.name} would go live for ${draft.audience}`, { description: PREVIEW_NOT_SAVED })}>
                Publish
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import Link from "next/link";
import { ArrowDown, ArrowUp, Eye, Loader2, Plus, ShieldCheck, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { describeCron, isValidCron, isValidTimeZone, nextCronRun } from "@/lib/workflows/cron";
import { ICON_OPTIONS, StepGlyph, WorkflowIcon } from "./icons";
import { StepConfigForm } from "./StepConfigForm";
import { PreviewPanel, type PreviewState, type PreviewStepResult } from "./PreviewPanel";
import { STEP_OUTPUTS } from "@/lib/workflows/step-outputs";
import { MAX_MINUTES_SAVED, estimateMinutesPerRun, formatMinutes } from "@/lib/workflows/impact";
import {
  PROVIDER_LABEL,
  TRIGGER_LABEL,
  type ActionInfo,
  type EventInfo,
  type TriggerType,
  type WorkflowDraft,
  type WorkflowStep,
  type WorkflowPermissionsInfo,
} from "./types";

const SCHEDULE_PRESETS = [
  { value: "0 * * * *", label: "Every hour" },
  { value: "0 9 * * *", label: "Every day at 09:00" },
  { value: "0 9 * * 1-5", label: "Weekdays at 09:00" },
  { value: "0 9 * * 1", label: "Mondays at 09:00" },
  { value: "0 9 1 * *", label: "The 1st of each month at 09:00" },
  { value: "custom", label: "Custom (cron)" },
];

const SHORT_TRIGGER: Record<TriggerType, string> = { manual: "By hand", schedule: "Schedule", event: "Event" };

const OUTPUTS = STEP_OUTPUTS;

const DEFAULT_CONFIG: Record<string, Record<string, unknown>> = {
  "corely.summarize": { sourceId: "{{ trigger.sourceId }}", since: "{{ trigger.startedAt }}" },
  "corely.notify": { to: "owner" },
  condition: { operator: "is_not_empty" },
  "http.request": { method: "POST", contentType: "application/json" },
};

function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function keyFor(type: string, steps: WorkflowStep[]): string {
  const base = (type.split(".").pop() ?? "step").replace(/[^a-z0-9_]/g, "_").slice(0, 30) || "step";
  let key = base;
  for (let i = 2; steps.some((s) => s.key === key); i++) key = `${base}_${i}`;
  return key;
}

/**
 * Create or edit a workflow: trigger, ordered steps with forms generated from each action's schema,
 * approval toggles (admins only for external actions), and enable/disable.
 */
export function WorkflowBuilder({
  open,
  mode,
  initial,
  actions,
  events,
  permissions,
  workflowOptions,
  ownerName,
  isOwner,
  notice,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: "create" | "edit";
  initial: WorkflowDraft;
  actions: ActionInfo[];
  events: EventInfo[];
  permissions: WorkflowPermissionsInfo;
  workflowOptions: Array<{ value: string; label: string }>;
  ownerName?: string | null;
  isOwner: boolean;
  /** Shown above the form, e.g. how a sentence was turned into this draft. */
  notice?: string | null;
  onClose: () => void;
  onSubmit: (draft: WorkflowDraft) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<WorkflowDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const previewRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(initial);
    setError(null);
    setSaving(false);
    setAdding("");
    setPreview({ status: "idle" });
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const estimatedMinutes = estimateMinutesPerRun(draft);
  const actionByType = useMemo(() => new Map(actions.map((a) => [a.type, a])), [actions]);
  const set = <K extends keyof WorkflowDraft>(key: K, value: WorkflowDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setStep = (index: number, patch: Partial<WorkflowStep>) =>
    setDraft((d) => ({ ...d, steps: d.steps.map((s, i) => (i === index ? { ...s, ...patch } : s)) }));

  const trigger = draft.trigger;
  const cron = trigger.type === "schedule" ? trigger.cron : "";
  const tz = trigger.type === "schedule" ? trigger.timezone : "";
  const preset = SCHEDULE_PRESETS.some((p) => p.value === cron) ? cron : "custom";
  const schedulePreview = useMemo(() => {
    if (trigger.type !== "schedule") return null;
    if (!isValidCron(cron)) return { error: "Not a valid schedule. Use 5 fields: minute hour day month weekday." };
    if (!isValidTimeZone(tz)) return { error: "Unknown time zone." };
    const next = nextCronRun(cron, tz);
    return { text: `${describeCron(cron, tz)} · next: ${next ? next.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never"}` };
  }, [trigger.type, cron, tz]);
  const eventInfo = trigger.type === "event" ? events.find((e) => e.value === trigger.event) : undefined;

  const setTriggerType = (type: TriggerType) => {
    if (type === trigger.type) return;
    if (type === "manual") set("trigger", { type: "manual" });
    else if (type === "schedule") set("trigger", { type: "schedule", cron: "0 9 * * 1-5", timezone: browserTimeZone() });
    else set("trigger", { type: "event", event: events[0]?.value ?? "source.synced", filters: [] });
  };

  const addStep = (type: string) => {
    if (!type) return;
    setDraft((d) => ({ ...d, steps: [...d.steps, { key: keyFor(type, d.steps), type, config: { ...(DEFAULT_CONFIG[type] ?? {}) } }] }));
    setAdding("");
  };
  const move = (index: number, delta: number) =>
    setDraft((d) => {
      const steps = [...d.steps];
      const [s] = steps.splice(index, 1);
      steps.splice(index + delta, 0, s);
      // A step can only depend on an earlier condition; drop links that moved out of order.
      return { ...d, steps: steps.map((st, i) => (st.when && !steps.slice(0, i).some((p) => p.key === st.when!.step) ? { ...st, when: undefined } : st)) };
    });
  const remove = (index: number) =>
    setDraft((d) => {
      const gone = d.steps[index].key;
      return { ...d, steps: d.steps.filter((_, i) => i !== index).map((s) => (s.when?.step === gone ? { ...s, when: undefined } : s)) };
    });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) return setError("Give the workflow a name.");
    if (schedulePreview?.error) return setError(schedulePreview.error);
    if (draft.enabled && draft.steps.length === 0) return setError("Add at least one step before turning the workflow on.");
    setError(null);
    setSaving(true);
    const ok = await onSubmit({ ...draft, title: draft.title.trim(), desc: draft.desc.trim() });
    setSaving(false);
    if (ok) onClose();
  };

  /** Run the read steps for real and show what the rest would send. Nothing is saved or sent. */
  const runPreview = async () => {
    if (draft.steps.length === 0) return setError("Add a step to preview.");
    if (schedulePreview?.error) return setError(schedulePreview.error);
    setError(null);
    setPreview({ status: "loading" });
    requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    try {
      const res = await apiFetch<{ steps: PreviewStepResult[] }>("/api/workflows/preview", {
        method: "POST",
        json: { title: draft.title.trim() || "Preview", trigger: draft.trigger, definition: { steps: draft.steps } },
      });
      setPreview({ status: "done", steps: res.steps });
    } catch (err) {
      setPreview({ status: "error", message: errorMessage(err, "Couldn't preview the workflow.") });
    }
    requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const actionOptions = actions.map((a) => ({
    value: a.type,
    label: `${PROVIDER_LABEL[a.provider] ?? a.provider} · ${a.label}`,
    description: a.availability.available ? a.description : `${a.availability.reason ?? "Not available"} — ${a.description}`,
  }));
  const behaviourChanged = mode === "edit" && !isOwner && (JSON.stringify(draft.trigger) !== JSON.stringify(initial.trigger) || JSON.stringify(draft.steps) !== JSON.stringify(initial.steps));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="xl"
      title={mode === "create" ? "New workflow" : "Edit workflow"}
      description="A workflow runs as its owner: it reads only what they can read and acts with their connected accounts. Steps that act in Slack, Linear, email or the web wait for approval."
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn--secondary wfx-preview-btn"
            onClick={runPreview}
            disabled={saving || preview.status === "loading" || draft.steps.length === 0}
            title="Run the read steps and see what the others would send. Nothing is posted."
          >
            {preview.status === "loading" ? <Loader2 className="animate-spin" /> : <Eye />}
            Preview
          </button>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="wfb-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {mode === "create" ? "Create workflow" : "Save changes"}
          </button>
        </>
      }
    >
      <form id="wfb-form" className="wf-form wfb" onSubmit={submit} noValidate>
        {error && (
          <div className="wfb-alert" role="alert">
            <TriangleAlert size={16} aria-hidden="true" /> {error}
          </div>
        )}
        {notice && (
          <div className="wfb-note wfb-note--drafted" role="note">
            <Sparkles size={15} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}
        {behaviourChanged && (
          <div className="wfb-note" role="note">
            Saving these changes makes you the owner: the workflow will run as you instead of {ownerName || "its current owner"}.
          </div>
        )}

        <section className="wfb-section" aria-labelledby="wfb-basics">
          <h3 id="wfb-basics" className="wfb-section__title">Basics</h3>
          <div className="wf-form-row">
            <div className="wf-form-group">
              <label className="wf-form-label" htmlFor="wfb-title">Name</label>
              <input id="wfb-title" className="ui-input" value={draft.title} maxLength={120} placeholder="e.g. Weekly Linear digest" onChange={(e) => set("title", e.target.value)} />
            </div>
            <div className="wf-form-group">
              <label className="wf-form-label" htmlFor="wfb-icon">Icon</label>
              <Select
                id="wfb-icon"
                value={draft.icon}
                onChange={(v) => set("icon", v)}
                options={ICON_OPTIONS.map((o) => ({ value: o.value, label: o.label, icon: <WorkflowIcon name={o.value} /> }))}
              />
            </div>
          </div>
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wfb-desc">
              Description <span className="wf-form-optional">(optional)</span>
            </label>
            <textarea id="wfb-desc" className="ui-input" rows={2} maxLength={1000} value={draft.desc} onChange={(e) => set("desc", e.target.value)} />
          </div>
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wfb-minutes">
              Time saved each run <span className="wf-form-optional">(minutes, optional)</span>
            </label>
            <input
              id="wfb-minutes"
              className="ui-input wfb-minutes"
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_MINUTES_SAVED}
              step={5}
              placeholder={String(estimatedMinutes)}
              value={draft.minutesSaved ?? ""}
              onChange={(e) => {
                const n = e.target.value === "" ? undefined : Math.max(0, Math.min(MAX_MINUTES_SAVED, Math.round(Number(e.target.value))));
                set("minutesSaved", Number.isFinite(n) ? n : undefined);
              }}
            />
            <div className="wf-form-hint">
              How long this would take someone by hand. It adds up to Time saved on Automations. Leave it empty to use the estimate from the steps ({formatMinutes(estimatedMinutes)}).
            </div>
          </div>
          <div className="wfb-toggle-row">
            <div>
              <div className="wf-form-label">Turned on</div>
              <div className="wf-form-hint">{draft.trigger.type === "manual" ? "Manual workflows only run when someone starts them." : "When on, the trigger starts runs automatically."}</div>
            </div>
            <Switch checked={draft.enabled} onCheckedChange={(v) => set("enabled", v)} label="Workflow turned on" />
          </div>
        </section>

        <section className="wfb-section" aria-labelledby="wfb-trigger">
          <h3 id="wfb-trigger" className="wfb-section__title">Trigger</h3>
          <SegmentedControl<TriggerType>
            label="Trigger type"
            fullWidth
            value={trigger.type}
            onChange={setTriggerType}
            segments={(Object.keys(TRIGGER_LABEL) as TriggerType[]).map((t) => ({ value: t, label: SHORT_TRIGGER[t] }))}
          />
          {trigger.type === "schedule" && (
            <>
              <div className="wf-form-row">
                <div className="wf-form-group">
                  <label className="wf-form-label" htmlFor="wfb-preset">Repeat</label>
                  <Select
                    id="wfb-preset"
                    value={preset}
                    onChange={(v) => v !== "custom" && set("trigger", { ...trigger, cron: v })}
                    options={SCHEDULE_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
                  />
                </div>
                <div className="wf-form-group">
                  <label className="wf-form-label" htmlFor="wfb-tz">Time zone</label>
                  <input id="wfb-tz" className="ui-input" value={tz} list="wfb-tz-list" onChange={(e) => set("trigger", { ...trigger, timezone: e.target.value })} />
                  <datalist id="wfb-tz-list">
                    {(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"]).map((z) => (
                      <option key={z} value={z} />
                    ))}
                  </datalist>
                </div>
              </div>
              <div className="wf-form-group">
                <label className="wf-form-label" htmlFor="wfb-cron">Cron expression</label>
                <input id="wfb-cron" className="ui-input wfb-mono" value={cron} onChange={(e) => set("trigger", { ...trigger, cron: e.target.value })} />
                <span className={schedulePreview?.error ? "wf-field-error" : "wf-form-hint"}>{schedulePreview?.error ?? schedulePreview?.text}</span>
              </div>
            </>
          )}
          {trigger.type === "event" && (
            <>
              <div className="wf-form-group">
                <label className="wf-form-label" htmlFor="wfb-event">When</label>
                <Select id="wfb-event" value={trigger.event} onChange={(v) => set("trigger", { type: "event", event: v, filters: [] })} options={events.map((e) => ({ value: e.value, label: e.label }))} />
              </div>
              <div className="wfb-filters">
                <div className="wf-form-label">Only when <span className="wf-form-optional">(optional filters, all must match)</span></div>
                {(trigger.filters ?? []).map((f, i) => (
                  <div key={i} className="wfb-filter">
                    <Select
                      aria-label="Field"
                      size="sm"
                      value={f.field}
                      onChange={(v) => set("trigger", { ...trigger, filters: trigger.filters!.map((x, j) => (j === i ? { ...x, field: v } : x)) })}
                      options={(eventInfo?.fields ?? []).map((fl) => ({ value: fl, label: fl }))}
                    />
                    <Select
                      aria-label="Test"
                      size="sm"
                      value={f.operator}
                      onChange={(v) => set("trigger", { ...trigger, filters: trigger.filters!.map((x, j) => (j === i ? { ...x, operator: v } : x)) })}
                      options={["equals", "not_equals", "contains", "greater_than", "less_than", "is_not_empty"].map((o) => ({ value: o, label: o.replace(/_/g, " ") }))}
                    />
                    <input
                      aria-label="Value"
                      className="ui-input"
                      value={f.value ?? ""}
                      onChange={(e) => set("trigger", { ...trigger, filters: trigger.filters!.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                    />
                    <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label="Remove filter" onClick={() => set("trigger", { ...trigger, filters: trigger.filters!.filter((_, j) => j !== i) })}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
                {(trigger.filters?.length ?? 0) < 5 && (
                  <button
                    type="button"
                    className="ui-btn ui-btn--ghost ui-btn--sm"
                    onClick={() => set("trigger", { ...trigger, filters: [...(trigger.filters ?? []), { field: eventInfo?.fields[0] ?? "", operator: "equals", value: "" }] })}
                  >
                    <Plus size={14} /> Add filter
                  </button>
                )}
              </div>
            </>
          )}
          <p className="wf-form-hint">
            Steps can use the trigger&apos;s data as <code>{"{{ trigger.<field> }}"}</code>
            {trigger.type === "event" && eventInfo ? ` (${eventInfo.fields.join(", ")})` : trigger.type === "schedule" ? " (scheduledFor)" : " (startedBy)"}.
          </p>
        </section>

        <section className="wfb-section" aria-labelledby="wfb-steps">
          <h3 id="wfb-steps" className="wfb-section__title">Steps</h3>
          {draft.steps.length === 0 && <p className="type-caption">No steps yet. Add the first one below.</p>}
          <ol className="wfb-steps">
            {draft.steps.map((step, index) => {
              const action = actionByType.get(step.type);
              const conditions = draft.steps.slice(0, index).filter((s) => s.type === "condition");
              const needsApproval = step.requiresApproval ?? action?.requiresApproval ?? false;
              return (
                <li key={step.key} className="wfb-step">
                  <div className="wfb-step__head">
                    <span className="wfb-step__num" aria-hidden="true">{index + 1}</span>
                    <StepGlyph type={step.type} size={28} />
                    <div className="wfb-step__title">
                      <div className="wfb-step__label">{action ? `${PROVIDER_LABEL[action.provider] ?? action.provider} · ${action.label}` : step.type}</div>
                      <div className="type-caption">
                        Results: {(OUTPUTS[step.type] ?? ["…"]).map((o) => <code key={o}>{`{{ steps.${step.key}.${o} }}`}</code>).reduce<React.ReactNode[]>((acc, el, i) => (i ? [...acc, " ", el] : [el]), [])}
                      </div>
                    </div>
                    <div className="wfb-step__tools">
                      <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label="Move step up" disabled={index === 0} onClick={() => move(index, -1)}>
                        <ArrowUp size={14} />
                      </button>
                      <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label="Move step down" disabled={index === draft.steps.length - 1} onClick={() => move(index, 1)}>
                        <ArrowDown size={14} />
                      </button>
                      <button type="button" className="ui-icon-btn ui-icon-btn--sm wf-delete-btn" aria-label={`Remove step ${index + 1}`} onClick={() => remove(index)}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {action && !action.availability.available && (
                    <div className="wfb-note wfb-note--warn">
                      <TriangleAlert size={14} aria-hidden="true" /> {action.availability.reason}
                      {action.availability.href && (
                        <Link href={action.availability.href} className="wfb-link">
                          Open Sources
                        </Link>
                      )}
                    </div>
                  )}
                  {!action && <div className="wfb-note wfb-note--warn">This step type no longer exists. Remove it.</div>}

                  {action && (
                    <StepConfigForm
                      idPrefix={`wfb-${step.key}`}
                      schema={action.schema}
                      value={step.config}
                      onChange={(config) => setStep(index, { config })}
                      workflowOptions={workflowOptions}
                    />
                  )}

                  <div className="wfb-step__foot">
                    {conditions.length > 0 && (
                      <div className="wf-form-group">
                        <label className="wf-form-label" htmlFor={`wfb-when-${step.key}`}>Run</label>
                        <Select
                          id={`wfb-when-${step.key}`}
                          size="sm"
                          value={step.when ? `${step.when.step}:${step.when.equals}` : "always"}
                          onChange={(v) => {
                            if (v === "always") return setStep(index, { when: undefined });
                            const [s, eq] = v.split(":");
                            setStep(index, { when: { step: s, equals: eq === "true" } });
                          }}
                          options={[
                            { value: "always", label: "Always" },
                            ...conditions.flatMap((c) => [
                              { value: `${c.key}:true`, label: `Only if "${c.key}" is true` },
                              { value: `${c.key}:false`, label: `Only if "${c.key}" is false` },
                            ]),
                          ]}
                        />
                      </div>
                    )}
                    {action?.external && (
                      <div className="wfb-toggle-row wfb-toggle-row--compact">
                        <div>
                          <div className="wf-form-label">
                            <ShieldCheck size={14} aria-hidden="true" /> Ask for approval before running
                          </div>
                          <div className="wf-form-hint">
                            {permissions.autoApprove ? "Only turn this off for actions you trust to run unattended." : "Only a workspace admin can turn this off."}
                          </div>
                        </div>
                        <Switch
                          checked={needsApproval}
                          disabled={!permissions.autoApprove}
                          onCheckedChange={(v) => setStep(index, { requiresApproval: v ? undefined : false })}
                          label="Ask for approval before running"
                        />
                      </div>
                    )}
                    <label className="wfb-check">
                      <input type="checkbox" checked={Boolean(step.continueOnError)} onChange={(e) => setStep(index, { continueOnError: e.target.checked || undefined })} />
                      Keep going if this step fails
                    </label>
                  </div>
                </li>
              );
            })}
          </ol>
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wfb-add">Add a step</label>
            <Select id="wfb-add" value={adding} onChange={addStep} options={actionOptions} placeholder="Choose what happens next…" searchable />
          </div>
        </section>

        <PreviewPanel ref={previewRef} state={preview} />
      </form>
    </Dialog>
  );
}

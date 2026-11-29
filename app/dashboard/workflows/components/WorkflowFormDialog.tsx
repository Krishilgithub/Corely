"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ICON_OPTIONS, WorkflowIcon } from "./icons";
import {
  ownerInitials,
  STATUS_HINT,
  STATUS_LABEL,
  TRIGGER_LABEL,
  type TriggerType,
  type WorkflowDraft,
  type WorkflowStatus,
} from "./types";

const TITLE_MAX = 120;
const DESC_MAX = 1000;
const TRIGGER_MAX = 200;

const TRIGGER_PLACEHOLDER: Record<TriggerType, string> = {
  Schedule: "e.g. Every Monday at 9:00",
  Event: "e.g. When a Linear issue is created in the Platform team",
  Condition: "e.g. When a Gmail thread about a project has more than 10 replies",
};

export interface PersonOption {
  value: string;
  label: string;
  name: string;
}

type Errors = { title?: string; triggerDesc?: string };

/** Create or edit a workflow definition. Saving never runs anything. */
export function WorkflowFormDialog({
  open,
  mode,
  initial,
  people,
  defaultOwnerId,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: "create" | "edit";
  initial: WorkflowDraft;
  people: PersonOption[];
  defaultOwnerId: string;
  onClose: () => void;
  /** Resolves true when saved; the dialog stays open on failure so nothing typed is lost. */
  onSubmit: (draft: WorkflowDraft) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<WorkflowDraft>(initial);
  const [ownerId, setOwnerId] = useState(defaultOwnerId);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(initial);
    const saved = people.find((p) => p.name === initial.ownerName)?.value;
    setOwnerId(saved ?? (mode === "create" ? defaultOwnerId : ""));
    setErrors({});
    setSaving(false);
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = <K extends keyof WorkflowDraft>(key: K, value: WorkflowDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    if (key in errors) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!draft.title.trim()) found.title = "Give the workflow a name.";
    if (!draft.triggerDesc.trim()) found.triggerDesc = "Describe when the workflow should start.";
    setErrors(found);
    if (found.title || found.triggerDesc) return;

    const owner = people.find((p) => p.value === ownerId);
    setSaving(true);
    const ok = await onSubmit({
      ...draft,
      title: draft.title.trim(),
      desc: draft.desc.trim(),
      triggerDesc: draft.triggerDesc.trim(),
      // No owner picked (e.g. the saved owner left the workspace): keep the saved one.
      ...(owner ? { ownerName: owner.name, owner: ownerInitials(owner.name) } : {}),
    });
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={mode === "create" ? "New workflow" : "Edit workflow"}
      description="Saves the definition only. Corely does not run workflows yet, so no trigger fires and no action is taken."
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="wf-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {mode === "create" ? "Save workflow" : "Save changes"}
          </button>
        </>
      }
    >
      <form id="wf-form" className="wf-form" onSubmit={submit} noValidate>
        <div className="wf-form-group">
          <label className="wf-form-label" htmlFor="wf-title">Name</label>
          <input
            id="wf-title"
            type="text"
            className={`ui-input${errors.title ? " wf-input-error" : ""}`}
            placeholder="e.g. Weekly project digest"
            value={draft.title}
            maxLength={TITLE_MAX}
            aria-invalid={!!errors.title}
            aria-describedby={errors.title ? "wf-title-error" : undefined}
            onChange={(e) => set("title", e.target.value)}
          />
          {errors.title && <span id="wf-title-error" className="wf-field-error">{errors.title}</span>}
        </div>

        <div className="wf-form-group">
          <label className="wf-form-label" htmlFor="wf-desc">
            What it should do <span className="wf-form-optional">(optional)</span>
          </label>
          <textarea
            id="wf-desc"
            className="ui-input"
            rows={3}
            maxLength={DESC_MAX}
            placeholder="e.g. Summarize the week's decisions and risks for the Atlas project and post them in #atlas on Slack."
            value={draft.desc}
            onChange={(e) => set("desc", e.target.value)}
          />
        </div>

        <div className="wf-form-row">
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wf-trigger-type">Trigger</label>
            <Select
              id="wf-trigger-type"
              value={draft.triggerType}
              onChange={(v) => set("triggerType", v as TriggerType)}
              options={(Object.keys(TRIGGER_LABEL) as TriggerType[]).map((t) => ({ value: t, label: TRIGGER_LABEL[t] }))}
            />
          </div>
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wf-icon">Icon</label>
            <Select
              id="wf-icon"
              value={draft.icon}
              onChange={(v) => set("icon", v)}
              options={ICON_OPTIONS.map((o) => ({ value: o.value, label: o.label, icon: <WorkflowIcon name={o.value} /> }))}
            />
          </div>
        </div>

        <div className="wf-form-group">
          <label className="wf-form-label" htmlFor="wf-trigger-desc">Trigger details</label>
          <input
            id="wf-trigger-desc"
            type="text"
            className={`ui-input${errors.triggerDesc ? " wf-input-error" : ""}`}
            placeholder={TRIGGER_PLACEHOLDER[draft.triggerType]}
            value={draft.triggerDesc}
            maxLength={TRIGGER_MAX}
            aria-invalid={!!errors.triggerDesc}
            aria-describedby={errors.triggerDesc ? "wf-trigger-error" : "wf-trigger-hint"}
            onChange={(e) => set("triggerDesc", e.target.value)}
          />
          {errors.triggerDesc ? (
            <span id="wf-trigger-error" className="wf-field-error">{errors.triggerDesc}</span>
          ) : (
            <span id="wf-trigger-hint" className="wf-form-hint">Plain words are fine. This is a note, not a schedule Corely acts on.</span>
          )}
        </div>

        <div className="wf-form-row">
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wf-status">Status</label>
            <Select
              id="wf-status"
              value={draft.status}
              onChange={(v) => set("status", v as WorkflowStatus)}
              options={(Object.keys(STATUS_LABEL) as WorkflowStatus[]).map((s) => ({
                value: s,
                label: STATUS_LABEL[s],
                description: STATUS_HINT[s],
              }))}
            />
          </div>
          <div className="wf-form-group">
            <label className="wf-form-label" htmlFor="wf-owner">Owner</label>
            <Select
              id="wf-owner"
              value={ownerId}
              onChange={setOwnerId}
              searchable={people.length > 6}
              placeholder="Choose an owner"
              options={people.map(({ value, label }) => ({ value, label }))}
            />
          </div>
        </div>
      </form>
    </Dialog>
  );
}

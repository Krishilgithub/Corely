"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { TagInput } from "@/components/ui/tag-input";
import { Select } from "@/components/ui/select";
import { PHASES, STATUS_LABEL, type ProjectOptions, type ProjectStatus, type ProjectSummary } from "../types";

type Props = {
  open: boolean;
  project?: ProjectSummary | null; // set when editing
  onClose: () => void;
  onSaved: (project: { id: string }) => void;
};

const toDateInput = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");

export default function ProjectFormModal({ open, project, onClose, onSaved }: Props) {
  const editing = !!project;
  const [options, setOptions] = useState<ProjectOptions | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    key: "",
    description: "",
    aliases: [] as string[],
    status: "active" as ProjectStatus,
    phase: "",
    ownerId: "",
    teamId: "",
    startDate: "",
    targetDate: "",
  });

  // Fill the form each time the modal opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setNameError(null);
    setOptionsError(null);
    setForm({
      name: project?.name ?? "",
      key: project?.key ?? "",
      description: project?.description ?? "",
      aliases: project?.aliases ?? [],
      status: project?.status ?? "active",
      phase: project?.phase ?? "",
      ownerId: project?.ownerId ?? "",
      teamId: project?.teamId ?? "",
      startDate: toDateInput(project?.startDate),
      targetDate: toDateInput(project?.targetDate),
    });
    apiFetch<ProjectOptions>("/api/projects/options")
      .then(d => {
        setOptions(d);
        if (!project) setForm(f => ({ ...f, ownerId: f.ownerId || d.currentUserId }));
      })
      .catch(err => setOptionsError(errorMessage(err, "Couldn't load people and teams.")));
  }, [open, project]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  const pick = (k: keyof typeof form) => (v: string) => setForm(f => ({ ...f, [k]: v }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setNameError("Give the project a name.");
      return;
    }
    if (form.startDate && form.targetDate && form.targetDate < form.startDate) {
      setError("The target date is before the start date. Pick a later target date.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await apiFetch<{ id: string }>(editing ? `/api/projects/${project!.id}` : "/api/projects", {
        method: editing ? "PATCH" : "POST",
        json: {
          ...form,
          aliases: form.aliases,
          phase: form.phase || null,
          ownerId: form.ownerId || null,
          teamId: form.teamId || null,
          startDate: form.startDate || null,
          targetDate: form.targetDate || null,
        },
      });
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the project. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={editing ? "Edit project" : "New project"}
      description={editing ? "Update the details Noviant uses to group this project's knowledge." : "Noviant gathers memory for this project from the sources you link to it."}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="pj-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {editing ? "Save changes" : "Create project"}
          </button>
        </>
      }
    >
      <form id="pj-form" onSubmit={submit} noValidate>
        <div className="pj-form-body">
          {error && <div className="pj-error" role="alert">{error}</div>}
          {optionsError && <div className="pj-error" role="alert">{optionsError} You can still save; set the owner and team later.</div>}

          <div className="pj-row">
            <div className="pj-field">
              <label htmlFor="pj-name">Name</label>
              <input
                id="pj-name"
                className={`ui-input${nameError ? " pj-input-error" : ""}`}
                value={form.name}
                onChange={e => { set("name")(e); if (nameError) setNameError(null); }}
                placeholder="Atlas mobile app"
                required
                maxLength={120}
                aria-invalid={!!nameError}
                aria-describedby={nameError ? "pj-name-error" : undefined}
              />
              {nameError && <span id="pj-name-error" className="pj-field-error">{nameError}</span>}
            </div>
            <div className="pj-field">
              <label htmlFor="pj-key">Key</label>
              <input id="pj-key" className="ui-input pj-key-input" value={form.key} onChange={set("key")} placeholder="ATL" maxLength={10} aria-describedby="pj-key-hint" />
              <span id="pj-key-hint" className="pj-hint">Short code used in tickets and docs.</span>
            </div>
          </div>

          <div className="pj-field">
            <label htmlFor="pj-desc">Description</label>
            <textarea id="pj-desc" className="ui-input" rows={3} value={form.description} onChange={set("description")} maxLength={2000}
              placeholder="What the project is about. Noviant uses this to find related content." />
          </div>

          <div className="pj-field">
            <label htmlFor="pj-aliases">Other names</label>
            <TagInput id="pj-aliases" value={form.aliases} onChange={aliases => setForm(f => ({ ...f, aliases }))} placeholder="Type a name, then press Enter" />
            <span className="pj-hint">Code names or old names. Noviant uses them to find the project&apos;s documents.</span>
          </div>

          <div className="pj-row">
            <div className="pj-field">
              <label htmlFor="pj-status">Status</label>
              <Select
                id="pj-status"
                value={form.status}
                onChange={pick("status")}
                options={(Object.keys(STATUS_LABEL) as ProjectStatus[]).map(s => ({ value: s, label: STATUS_LABEL[s] }))}
              />
            </div>
            <div className="pj-field">
              <label htmlFor="pj-phase">Phase</label>
              <Select
                id="pj-phase"
                value={form.phase}
                onChange={pick("phase")}
                options={[{ value: "", label: "Not set" }, ...PHASES.map(p => ({ value: p.value, label: p.label }))]}
              />
            </div>
          </div>

          <div className="pj-row">
            <div className="pj-field">
              <label htmlFor="pj-owner">Owner</label>
              <Select
                id="pj-owner"
                value={form.ownerId}
                onChange={pick("ownerId")}
                searchable
                options={[{ value: "", label: "No owner" }, ...(options?.members ?? []).map(m => ({ value: m.id, label: m.name || m.email, description: m.name ? m.email : undefined }))]}
              />
            </div>
            <div className="pj-field">
              <label htmlFor="pj-team">Team</label>
              <Select
                id="pj-team"
                value={form.teamId}
                onChange={pick("teamId")}
                options={[{ value: "", label: "No team" }, ...(options?.teams ?? []).map(t => ({ value: t.id, label: t.name }))]}
              />
            </div>
          </div>

          <div className="pj-row">
            <div className="pj-field">
              <label htmlFor="pj-start">Start date</label>
              <input id="pj-start" type="date" className="ui-input" value={form.startDate} onChange={set("startDate")} />
            </div>
            <div className="pj-field">
              <label htmlFor="pj-target">Target date</label>
              <input id="pj-target" type="date" className="ui-input" value={form.targetDate} onChange={set("targetDate")} />
            </div>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

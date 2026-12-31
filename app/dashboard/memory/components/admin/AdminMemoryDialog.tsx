"use client";

import { useEffect, useMemo, useState } from "react";
import { EyeOff, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { CATEGORY_META, categoryMeta } from "../categories";
import type { AdminMemory, ForgetTarget } from "./types";
import { MemoryProvenance } from "./Provenance";

const TITLE_MAX = 200;
const CONTENT_MAX = 5000;

const STATUS_OPTIONS = [
  { value: "active", label: "In force", description: "Ask Noviant uses it" },
  { value: "superseded", label: "Superseded", description: "Replaced by a newer decision; kept as history" },
  { value: "archived", label: "Archived", description: "Kept, but Noviant no longer uses it" },
];

type Errors = { title?: string; content?: string };

/**
 * One memory in "Manage memory": where it came from, and a form to correct it. Memories from documents
 * the admin can't open show provenance only and accept status changes (archive / restore) and delete.
 */
export function AdminMemoryDialog({
  memory,
  projects,
  onClose,
  onSaved,
  onDelete,
  onForget,
}: {
  memory: AdminMemory | null;
  projects: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: () => void;
  onDelete: (m: AdminMemory) => void;
  onForget: (t: ForgetTarget) => void;
}) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState("decision");
  const [topic, setTopic] = useState("");
  const [status, setStatus] = useState("active");
  const [projectId, setProjectId] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!memory) return;
    setTitle(memory.title ?? "");
    setContent(memory.content ?? "");
    setCategory(memory.category);
    setTopic(memory.topic ?? "");
    setStatus(memory.status);
    setProjectId(memory.project?.id ?? "");
    setErrors({});
    setSaving(false);
  }, [memory]);

  const categoryOptions = useMemo(() => {
    const keys = Object.keys(CATEGORY_META);
    if (memory && !keys.includes(memory.category)) keys.push(memory.category);
    return keys.map((value) => ({ value, label: categoryMeta(value).label, icon: categoryMeta(value).icon }));
  }, [memory]);

  const projectOptions = useMemo(
    () => [{ value: "", label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))],
    [projects]
  );

  if (!memory) return null;
  const redacted = memory.redacted;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    if (!redacted) {
      const next: Errors = {};
      if (!title.trim()) next.title = "Give the memory a short title.";
      if (!content.trim()) next.content = "Add the details worth remembering.";
      setErrors(next);
      if (next.title || next.content) return;
      if (title.trim() !== memory.title) payload.title = title.trim();
      if (content.trim() !== memory.content) payload.content = content.trim();
      if (category !== memory.category) payload.category = category;
      if ((topic.trim() || null) !== memory.topic) payload.topic = topic.trim() || null;
      if ((projectId || null) !== (memory.project?.id ?? null)) payload.projectId = projectId || null;
    }
    if (status !== memory.status) payload.status = status;
    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/api/admin/memory/${encodeURIComponent(memory.id)}`, { method: "PATCH", json: payload });
      toast.success("Memory corrected", { description: "Noviant uses your version from now on and won't overwrite it." });
      onSaved();
    } catch (err) {
      toast.error("Couldn't save this memory", { description: errorMessage(err) });
      setSaving(false);
    }
  };

  const doc = memory.document;
  const canForgetDoc = memory.origin === "extracted" && doc;

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={redacted ? "Memory from a document you can't open" : "Edit memory"}
      description={
        redacted
          ? "Its text stays hidden from you. You can archive, restore or delete it."
          : "Your correction is used everywhere at once, and automatic learning never overwrites it."
      }
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn--ghost mm-dialog-delete"
            onClick={() => onDelete(memory)}
            disabled={saving}
          >
            <Trash2 /> Delete
          </button>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="mm-edit-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save
          </button>
        </>
      }
    >
      <form id="mm-edit-form" className="mem-form" onSubmit={submit} noValidate>
        <MemoryProvenance memory={memory} />

        {redacted ? (
          <p className="mm-redacted-note">
            <EyeOff size={16} aria-hidden="true" />
            <span>
              From a document you can&apos;t open. Noviant never shows its text to people without access to the document, admins included.
            </span>
          </p>
        ) : (
          <>
            <div className="mem-form-group">
              <label className="mem-form-label" htmlFor="mm-title">Title</label>
              <input
                id="mm-title"
                className={`ui-input ${errors.title ? "error" : ""}`}
                value={title}
                maxLength={TITLE_MAX}
                aria-invalid={!!errors.title}
                aria-describedby={errors.title ? "mm-title-error" : undefined}
                onChange={(e) => setTitle(e.target.value)}
              />
              {errors.title && <span id="mm-title-error" className="mem-form-error">{errors.title}</span>}
            </div>
            <div className="mem-form-group">
              <label className="mem-form-label" htmlFor="mm-content">Details</label>
              <textarea
                id="mm-content"
                className={`ui-input mem-form-textarea ${errors.content ? "error" : ""}`}
                value={content}
                maxLength={CONTENT_MAX}
                aria-invalid={!!errors.content}
                aria-describedby={errors.content ? "mm-content-error" : undefined}
                onChange={(e) => setContent(e.target.value)}
              />
              {errors.content && <span id="mm-content-error" className="mem-form-error">{errors.content}</span>}
            </div>
            <div className="mm-form-grid">
              <div className="mem-form-group">
                <label className="mem-form-label" htmlFor="mm-category">Category</label>
                <Select id="mm-category" value={category} onChange={setCategory} options={categoryOptions} />
              </div>
              <div className="mem-form-group">
                <label className="mem-form-label" htmlFor="mm-topic">Topic <span className="mem-form-optional">(optional)</span></label>
                <input id="mm-topic" className="ui-input" value={topic} maxLength={60} placeholder="e.g. pricing model" onChange={(e) => setTopic(e.target.value)} />
              </div>
              <div className="mem-form-group">
                <label className="mem-form-label" htmlFor="mm-project">Project</label>
                <Select id="mm-project" value={projectId} onChange={setProjectId} options={projectOptions} searchable={projects.length > 8} />
              </div>
            </div>
          </>
        )}

        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mm-status">Status</label>
          <Select id="mm-status" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
        </div>

        {canForgetDoc && (
          <div className="mm-forget-row">
            <span className="mem-form-hint">
              {doc!.extractionOff
                ? "Noviant no longer learns from this document."
                : "Wrong more than once? Forget what Noviant learned from this document."}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn--secondary ui-btn--sm"
              disabled={saving}
              onClick={() => onForget({ kind: "document", id: doc!.id, name: doc!.title, type: memory.source?.type ?? null, extractionOff: doc!.extractionOff })}
            >
              Forget this document…
            </button>
          </div>
        )}
      </form>
    </Dialog>
  );
}

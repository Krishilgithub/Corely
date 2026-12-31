"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { TagInput } from "@/components/ui/tag-input";
import { Switch } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import type { MemoryItem } from "../types";
import { EDITABLE_CATEGORIES, categoryMeta } from "./categories";

const TITLE_MAX = 200;
const CONTENT_MAX = 5000;

type Errors = { title?: string; content?: string };

/** Add a memory, or edit one when `memory` is set. */
export function MemoryFormDialog({
  open,
  memory,
  onClose,
  onSaved,
}: {
  open: boolean;
  memory: MemoryItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = !!memory;
  const [category, setCategory] = useState<string>("decision");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [topic, setTopic] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCategory(memory?.category ?? "decision");
    setTitle(memory?.title ?? "");
    setContent(memory?.content ?? "");
    setTags(memory?.badges ?? []);
    setTopic(memory?.topic ?? "");
    setIsPrivate(memory?.visibility === "private");
    setErrors({});
    setSaving(false);
  }, [open, memory]);

  // Keep a category that came from project memory (e.g. "risk") selectable when editing it.
  const categoryValues: string[] = [...EDITABLE_CATEGORIES];
  if (memory && !categoryValues.includes(memory.category)) categoryValues.push(memory.category);

  const validate = (): Errors => {
    const next: Errors = {};
    if (!title.trim()) next.title = "Give the memory a short title.";
    else if (title.trim().length > TITLE_MAX) next.title = `Keep the title under ${TITLE_MAX} characters.`;
    if (!content.trim()) next.content = "Add the details worth remembering.";
    else if (content.trim().length > CONTENT_MAX) next.content = `Keep the details under ${CONTENT_MAX} characters.`;
    return next;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    if (found.title || found.content) return;

    setSaving(true);
    try {
      // Only the author can change who sees a memory.
      const canSetPrivacy = !editing || memory!.mine;
      const payload = {
        category,
        title: title.trim(),
        content: content.trim(),
        badges: tags,
        topic: topic.trim() || null,
        ...(canSetPrivacy ? { visibility: isPrivate ? "private" : "workspace" } : {}),
      };
      if (editing) {
        await apiFetch(`/api/memory?id=${encodeURIComponent(memory!.id)}`, { method: "PATCH", json: payload });
        toast.success("Memory updated");
      } else {
        await apiFetch("/api/memory", { method: "POST", json: payload });
        toast.success("Saved to memory");
      }
      onSaved();
    } catch (err) {
      // Keep the dialog open so nothing typed is lost.
      toast.error(editing ? "Couldn't update this memory" : "Couldn't save this memory", { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="md"
      title={editing ? "Edit memory" : "Add to memory"}
      description={
        editing
          ? "Changes are visible to everyone in your workspace."
          : "Save a decision, fact or note your team should be able to find later. Noviant can use it when answering questions."
      }
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="mem-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {editing ? "Save changes" : "Save memory"}
          </button>
        </>
      }
    >
      <form id="mem-form" className="mem-form" onSubmit={submit} noValidate>
        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mem-category">Category</label>
          <Select
            id="mem-category"
            value={category}
            onChange={setCategory}
            options={categoryValues.map((value) => ({ value, label: categoryMeta(value).label, icon: categoryMeta(value).icon }))}
          />
        </div>

        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mem-title">Title</label>
          <input
            id="mem-title"
            type="text"
            className={`ui-input ${errors.title ? "error" : ""}`}
            placeholder="e.g. We moved billing to annual plans only"
            value={title}
            maxLength={TITLE_MAX}
            aria-invalid={!!errors.title}
            aria-describedby={errors.title ? "mem-title-error" : undefined}
            onChange={(e) => {
              setTitle(e.target.value);
              if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }));
            }}
          />
          {errors.title && <span id="mem-title-error" className="mem-form-error">{errors.title}</span>}
        </div>

        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mem-content">Details</label>
          <textarea
            id="mem-content"
            className={`ui-input mem-form-textarea ${errors.content ? "error" : ""}`}
            placeholder="What happened, who decided, and why."
            value={content}
            maxLength={CONTENT_MAX}
            aria-invalid={!!errors.content}
            aria-describedby={errors.content ? "mem-content-error" : undefined}
            onChange={(e) => {
              setContent(e.target.value);
              if (errors.content) setErrors((prev) => ({ ...prev, content: undefined }));
            }}
          />
          {errors.content && <span id="mem-content-error" className="mem-form-error">{errors.content}</span>}
        </div>

        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mem-topic">Topic <span className="mem-form-optional">(optional)</span></label>
          <input
            id="mem-topic"
            type="text"
            className="ui-input"
            placeholder="e.g. pricing model"
            value={topic}
            maxLength={60}
            aria-describedby="mem-topic-hint"
            onChange={(e) => setTopic(e.target.value)}
          />
          <span id="mem-topic-hint" className="mem-form-hint">
            A newer decision on the same topic replaces older ones, and the older ones stay in the history.
          </span>
        </div>

        <div className="mem-form-group">
          <label className="mem-form-label" htmlFor="mem-tags">Tags <span className="mem-form-optional">(optional)</span></label>
          <TagInput id="mem-tags" value={tags} onChange={setTags} max={10} placeholder="Type a tag, then press Enter" />
        </div>

        {(!editing || memory!.mine) && (
          <div className="mem-form-switch-row">
            <div>
              <label className="mem-form-label" htmlFor="mem-private">Only me</label>
              <span className="mem-form-hint">Hidden from everyone else. Noviant uses it only in your own answers.</span>
            </div>
            <Switch id="mem-private" checked={isPrivate} onCheckedChange={setIsPrivate} />
          </div>
        )}
      </form>
    </Dialog>
  );
}

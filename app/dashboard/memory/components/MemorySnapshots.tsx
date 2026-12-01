"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { Camera, GitCompare, Loader2, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ErrorState } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import type { SnapshotSummary } from "../types";

interface DiffItem { id: string; type: string; title: string; status: string }
interface SnapshotDiff {
  added: DiffItem[];
  removed: DiffItem[];
  changed: Array<{ before: DiffItem; after: DiffItem; fields: string[] }>;
  unchanged: number;
}
interface CompareResponse {
  snapshot: { id: string; title: string; createdAt: string };
  against: { id: string; title: string; createdAt: string };
  diff: SnapshotDiff;
}

const FIELD_LABEL: Record<string, string> = { title: "title", content: "details", status: "status" };

function DiffList({ title, icon, items, render }: { title: string; icon: React.ReactNode; items: unknown[]; render: (i: number) => React.ReactNode }) {
  if (items.length === 0) return null;
  return (
    <section className="mem-diff-section">
      <h4 className="mem-diff-heading">{icon} {title} <span className="type-caption">({items.length})</span></h4>
      <ul className="mem-diff-list">{items.slice(0, 50).map((_, i) => <li key={i}>{render(i)}</li>)}</ul>
      {items.length > 50 && <p className="type-caption">…and {items.length - 50} more.</p>}
    </section>
  );
}

/** Sidebar card: save a frozen copy of memory, and compare a snapshot with now or another snapshot. */
export function MemorySnapshots({ canWrite }: { canWrite: boolean }) {
  const confirm = useConfirm();
  const [list, setList] = useState<SnapshotSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<SnapshotSummary | null>(null);
  const [against, setAgainst] = useState("current");
  const [compare, setCompare] = useState<CompareResponse | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList((await apiFetch<{ snapshots: SnapshotSummary[] }>("/api/memory/snapshots")).snapshots);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load snapshots."));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setCompare(null);
    setCompareError(null);
    apiFetch<CompareResponse>(`/api/memory/snapshots/${open.id}?compare=${encodeURIComponent(against)}`)
      .then((d) => alive && setCompare(d))
      .catch((err) => alive && setCompareError(errorMessage(err)));
    return () => { alive = false; };
  }, [open, against]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await apiFetch("/api/memory/snapshots", { method: "POST", json: { title: title.trim() } });
      toast.success("Snapshot saved");
      setCreating(false);
      setTitle("");
      load();
    } catch (err) {
      toast.error("Couldn't save the snapshot", { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (s: SnapshotSummary) => {
    const ok = await confirm({ title: "Delete this snapshot?", description: `"${s.title}" is deleted for everyone. Memory itself is not changed.`, confirmLabel: "Delete snapshot", tone: "danger" });
    if (!ok) return;
    try {
      await apiFetch(`/api/memory/snapshots?id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
      setOpen(null);
      load();
    } catch (err) {
      toast.error("Couldn't delete the snapshot", { description: errorMessage(err) });
    }
  };

  const others = (list ?? []).filter((s) => s.hasContent && s.id !== open?.id);
  const diff = compare?.diff;

  return (
    <section className="mem-panel-section" aria-labelledby="mem-snap-title">
      <div className="mem-sidebar-card-header mem-snap-header">
        <h3 id="mem-snap-title" className="mem-panel-heading">Snapshots</h3>
        {canWrite && (
          <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setCreating(true)}>
            <Camera /> Save snapshot
          </button>
        )}
      </div>
      <p className="type-caption">A frozen copy of the memory everyone can see. Compare one with today to see what changed.</p>

      {error ? (
        <ErrorState compact title="Couldn't load snapshots" message={error} onRetry={load} />
      ) : list === null ? (
        <div className="ui-skeleton mem-history-skeleton" />
      ) : list.length === 0 ? (
        <p className="type-caption">No snapshots yet.</p>
      ) : (
        <ul className="mem-snap-list">
          {list.slice(0, 6).map((s) => (
            <li key={s.id}>
              <button type="button" className="mem-snap-row" onClick={() => { setAgainst("current"); setOpen(s); }} disabled={!s.hasContent} title={s.hasContent ? undefined : "Saved before snapshots captured memory"}>
                <span className="mem-snap-row__text">
                  <span className="mem-snap-row__title">{s.title}</span>
                  <span className="type-caption">{format(new Date(s.createdAt), "d MMM yyyy")} · {s.hasContent ? `${s.count} memories` : "empty"}</span>
                </span>
                {s.hasContent && <GitCompare size={14} aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        size="sm"
        title="Save a memory snapshot"
        description="Freezes the memory everyone in the workspace can see right now. Private memories and memory from restricted documents are left out."
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setCreating(false)} disabled={saving}>Cancel</button>
            <button type="submit" form="mem-snap-form" className="ui-btn ui-btn--primary" disabled={saving || !title.trim()}>
              {saving && <Loader2 className="animate-spin" />} Save snapshot
            </button>
          </>
        }
      >
        <form id="mem-snap-form" className="mem-form" onSubmit={save}>
          <div className="mem-form-group">
            <label className="mem-form-label" htmlFor="mem-snap-title">Name</label>
            <input id="mem-snap-title" className="ui-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Before the Q3 planning" />
          </div>
        </form>
      </Dialog>

      <Dialog
        open={open !== null}
        onClose={() => setOpen(null)}
        size="lg"
        title={open?.title ?? ""}
        description={open ? `Saved ${format(new Date(open.createdAt), "d MMM yyyy, HH:mm")} · ${open.count} memories` : undefined}
        footer={
          open && (
            <>
              {canWrite && (
                <button type="button" className="ui-btn ui-btn--destructive mem-detail-delete" onClick={() => remove(open)}>
                  <Trash2 /> Delete
                </button>
              )}
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setOpen(null)}>Close</button>
            </>
          )
        }
      >
        <div className="mem-detail">
          <div className="mem-form-group">
            <label className="mem-form-label" htmlFor="mem-snap-against">Compare with</label>
            <Select
              id="mem-snap-against"
              value={against}
              onChange={setAgainst}
              options={[{ value: "current", label: "Memory now" }, ...others.map((s) => ({ value: s.id, label: `${s.title} (${format(new Date(s.createdAt), "d MMM yyyy")})` }))]}
            />
          </div>
          {compareError ? (
            <ErrorState compact title="Couldn't compare" message={compareError} />
          ) : !diff ? (
            <div className="ui-skeleton mem-history-skeleton" aria-label="Comparing" />
          ) : diff.added.length + diff.removed.length + diff.changed.length === 0 ? (
            <p className="type-caption">Nothing changed. {diff.unchanged} memories are the same.</p>
          ) : (
            <>
              <p className="type-caption">
                From the older to the newer: {diff.added.length} added, {diff.removed.length} removed, {diff.changed.length} changed, {diff.unchanged} the same.
              </p>
              <DiffList title="Added" icon={<Plus size={14} aria-hidden="true" />} items={diff.added} render={(i) => diff.added[i].title} />
              <DiffList title="Removed" icon={<Minus size={14} aria-hidden="true" />} items={diff.removed} render={(i) => diff.removed[i].title} />
              <DiffList
                title="Changed"
                icon={<Pencil size={14} aria-hidden="true" />}
                items={diff.changed}
                render={(i) => (
                  <>
                    {diff.changed[i].after.title}
                    <span className="type-caption"> · {diff.changed[i].fields.map((f) => FIELD_LABEL[f] ?? f).join(", ")}{diff.changed[i].fields.includes("status") ? ` (${diff.changed[i].before.status} → ${diff.changed[i].after.status})` : ""}</span>
                  </>
                )}
              />
            </>
          )}
        </div>
      </Dialog>
    </section>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Database } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";

/** A connected source, as GET /api/sources lists it. */
export interface ScopeSource {
  id: string;
  name: string;
  type: string;
  status: string;
  itemsIndexed: number;
}

function statusNote(src: ScopeSource): string {
  if (src.status === "syncing") return "Syncing…";
  if (src.status === "error") return "Sync failed";
  if (src.itemsIndexed > 0) return `${src.itemsIndexed.toLocaleString()} item${src.itemsIndexed === 1 ? "" : "s"} indexed`;
  return "Nothing indexed yet";
}

/**
 * Lets the user limit the next questions to some of their connected sources.
 * The server intersects the choice with what the user may already read, so this
 * can only narrow a search.
 */
export function SourceScopeDialog({
  open,
  onClose,
  selected,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  selected: ScopeSource[];
  onApply: (sources: ScopeSource[]) => void;
}) {
  const [sources, setSources] = useState<ScopeSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ sources: ScopeSource[] }>("/api/sources");
      setSources(data.sources ?? []);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load your sources."));
    } finally {
      setLoading(false);
    }
  }, []);

  // Fresh list and the current choice each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setDraft(new Set(selected.map((s) => s.id)));
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id: string) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const apply = () => {
    const picked = (sources ?? []).filter((s) => draft.has(s.id));
    onApply(picked);
    onClose();
  };

  const clear = () => {
    onApply([]);
    onClose();
  };

  const count = draft.size;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Choose sources to search"
      description="Noviant will answer only from the sources you pick. Leave all unticked to search everything you can access."
      size="md"
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={clear}>
            Search all sources
          </button>
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            onClick={apply}
            disabled={!sources || count === 0}
          >
            {count === 0 ? "Pick at least one source" : `Search ${count} source${count === 1 ? "" : "s"}`}
          </button>
        </>
      }
    >
      {loading && !sources && (
        <div className="ac-scope-list" aria-busy="true" aria-label="Loading sources">
          {[0, 1, 2].map((i) => (
            <div key={i} className="ui-skeleton ac-scope-skel" />
          ))}
        </div>
      )}

      {error && !loading && (
        <ErrorState compact title="Couldn't load your sources" message={error} onRetry={() => void load()} />
      )}

      {sources && !error && sources.length === 0 && (
        <EmptyState
          compact
          icon={<Database />}
          title="No sources connected"
          description="Connect a tool first, then you can limit questions to it."
          action={
            <Link href="/dashboard/sources" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={onClose}>
              Connect a source
            </Link>
          }
        />
      )}

      {sources && !error && sources.length > 0 && (
        <fieldset className="ac-scope-list">
          <legend className="ac-sr-only">Sources</legend>
          {sources.map((src) => {
            const id = `ac-scope-${src.id}`;
            return (
              <label key={src.id} htmlFor={id} className="ac-scope-item">
                <input
                  id={id}
                  type="checkbox"
                  className="ac-scope-check"
                  checked={draft.has(src.id)}
                  onChange={() => toggle(src.id)}
                />
                <SourceLogo type={src.type} size={16} />
                <span className="ac-scope-text">
                  <span className="ac-scope-name">{src.name}</span>
                  <span className="type-caption">{statusNote(src)}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
    </Dialog>
  );
}

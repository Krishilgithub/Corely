"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2, Lock, Plus, Search, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { documentAccessLabel, sourceTypeLabel, type DocumentAccess, type Source } from "./source-utils";

interface ManageDoc {
  id: string;
  title: string;
  fileType: string | null;
  indexedAt: string | null;
  updatedAt: string;
  /** Who can open it, mirrored from its tool (CON-02). */
  access?: DocumentAccess;
}

interface DocPage {
  documents?: ManageDoc[];
  hasMore?: boolean;
  nextCursor?: string | null;
}

/** Documents fetched per request; "Show more" fetches the next page with the cursor. */
const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;

function fileTypeLabel(t: string | null) {
  if (!t) return "File";
  if (t === "manual_upload") return "Manual";
  return t.replace(/_/g, " ").toUpperCase();
}

/**
 * Documents indexed under one source: search by title (server side), page through with a
 * cursor, see who can open each one, delete (with confirmation), and add text by hand.
 */
export function ManageDocumentsDialog({
  source,
  canWrite,
  onClose,
  onChanged,
}: {
  /** The dialog is open while this is set. */
  source: Source | null;
  canWrite: boolean;
  onClose: () => void;
  /** Called after a document was added or deleted, so counts refresh. */
  onChanged: () => void;
}) {
  const confirm = useConfirm();
  const [docs, setDocs] = useState<ManageDoc[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Only the latest request may update the list (typing fires several).
  const requestRef = useRef(0);

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [fileType, setFileType] = useState("manual_upload");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const sourceId = source?.id ?? null;
  const toolName = source ? sourceTypeLabel(source.type) : "";

  const pageUrl = (id: string, q: string, cursor?: string | null) => {
    const params = new URLSearchParams({ sourceId: id, limit: String(PAGE_SIZE) });
    if (q) params.set("q", q);
    if (cursor) params.set("cursor", cursor);
    return `/api/documents?${params.toString()}`;
  };

  // First page for a source and title search.
  const load = useCallback(async (id: string, q: string) => {
    const req = ++requestRef.current;
    setDocs(null);
    setLoadError(null);
    setMoreError(null);
    setNextCursor(null);
    try {
      const data = await apiFetch<DocPage>(pageUrl(id, q));
      if (req !== requestRef.current) return;
      setDocs(data?.documents ?? []);
      setNextCursor(data?.hasMore ? data.nextCursor ?? null : null);
      setSearched(q);
    } catch (err) {
      if (req !== requestRef.current) return;
      setLoadError(errorMessage(err, "Couldn't load the documents for this source."));
    }
  }, []);

  const loadMore = async () => {
    if (!sourceId || !nextCursor || loadingMore) return;
    const req = requestRef.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const data = await apiFetch<DocPage>(pageUrl(sourceId, searched, nextCursor));
      if (req !== requestRef.current) return;
      const more = data?.documents ?? [];
      setDocs((prev) => {
        const seen = new Set((prev ?? []).map((d) => d.id));
        return [...(prev ?? []), ...more.filter((d) => !seen.has(d.id))];
      });
      setNextCursor(data?.hasMore ? data.nextCursor ?? null : null);
    } catch (err) {
      if (req === requestRef.current) setMoreError(errorMessage(err, "Couldn't load more documents."));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!sourceId) return;
    setQuery("");
    setAdding(false);
    void load(sourceId, "");
  }, [sourceId, load]);

  // Title search runs on the server (the list is paged), shortly after typing stops.
  useEffect(() => {
    if (!sourceId) return;
    const q = query.trim();
    if (q === searched) return;
    const t = window.setTimeout(() => void load(sourceId, q), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query, searched, sourceId, load]);

  const visible = docs ?? [];

  const remove = async (doc: ManageDoc) => {
    if (!source) return;
    const fromTool = source.type !== "manual_upload";
    const ok = await confirm({
      title: `Delete “${doc.title}”?`,
      description: fromTool
        ? `This removes 1 indexed item and its search index from Corely, so Ask Corely can no longer cite it. The original in ${toolName} isn't touched, and the next sync adds it back if it still exists there.`
        : "This removes 1 indexed item and its search index from Corely, so Ask Corely can no longer cite it. This can't be undone.",
      confirmLabel: "Delete document",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingId(doc.id);
    try {
      await apiFetch(`/api/documents/${doc.id}`, { method: "DELETE" });
      setDocs((prev) => (prev ?? []).filter((d) => d.id !== doc.id));
      toast.success(`Deleted “${doc.title}”`);
      onChanged();
    } catch (err) {
      toast.error(`Couldn't delete “${doc.title}”`, { description: errorMessage(err) });
    } finally {
      setDeletingId(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!source) return;
    if (!title.trim() || !content.trim()) {
      toast.error("Add a title and some text before indexing.");
      return;
    }
    setSubmitting(true);
    try {
      const data = await apiFetch<{ document: ManageDoc; warning?: string | null }>("/api/documents", {
        method: "POST",
        json: { sourceId: source.id, title: title.trim(), fileType: fileType || "manual_upload", rawContent: content.trim() },
      });
      if (data?.document && !searched) setDocs((prev) => [data.document, ...(prev ?? [])]);
      if (data?.warning) toast.warning(`“${title.trim()}” was saved with a problem`, { description: data.warning });
      else toast.success(`Indexed “${title.trim()}”`);
      setTitle("");
      setContent("");
      setAdding(false);
      onChanged();
    } catch (err) {
      toast.error("The document wasn't indexed", { description: errorMessage(err) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={source !== null}
      onClose={onClose}
      dismissible={!submitting}
      size="xl"
      title={source ? `Documents in ${source.name}` : "Documents"}
      description={
        canWrite
          ? "Browse what Corely has indexed from this source, delete items, or add text by hand."
          : "Browse what Corely has indexed from this source."
      }
    >
      <div className="src-docs">
        <div className="src-docs__toolbar">
          {!adding && (
            <div className="src-search src-search--sm">
              <Search aria-hidden="true" />
              <input
                type="search"
                className="ui-input"
                placeholder="Search by title"
                aria-label="Search documents by title"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          )}
          {canWrite && (
            <button
              type="button"
              className={`ui-btn ui-btn--sm ${adding ? "ui-btn--secondary" : "ui-btn--primary"}`}
              onClick={() => setAdding((a) => !a)}
              disabled={submitting}
              aria-expanded={adding}
            >
              {adding ? "Back to documents" : (
                <>
                  <Plus aria-hidden="true" /> Add text
                </>
              )}
            </button>
          )}
        </div>

        {adding ? (
          <form onSubmit={submit} className="src-form">
            <p className="type-caption">
              Paste plain text. Corely splits it into chunks, embeds them and makes the text searchable in Ask Corely.
            </p>
            <div className="src-field">
              <label className="type-label" htmlFor="src-doc-title">
                Title
              </label>
              <input
                id="src-doc-title"
                type="text"
                className="ui-input"
                required
                placeholder="e.g. Q3 budget notes"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="src-field">
              <label className="type-label" htmlFor="src-doc-type">
                Type label
              </label>
              <Select
                id="src-doc-type"
                value={fileType}
                onChange={(v) => setFileType(v)}
                disabled={submitting}
                options={[
                  { value: "manual_upload", label: "Manual" },
                  { value: "txt", label: "Text" },
                  { value: "md", label: "Markdown" },
                  { value: "pdf", label: "PDF text" },
                ]}
              />
            </div>
            <div className="src-field">
              <label className="type-label" htmlFor="src-doc-content">
                Text
              </label>
              <textarea
                id="src-doc-content"
                className="ui-input src-textarea"
                required
                rows={8}
                placeholder="Paste the text to index"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="src-form__actions">
              <button type="submit" className="ui-btn ui-btn--primary" disabled={submitting} aria-busy={submitting}>
                {submitting ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" /> Indexing…
                  </>
                ) : (
                  "Index document"
                )}
              </button>
            </div>
          </form>
        ) : loadError ? (
          <ErrorState title="Couldn't load documents" message={loadError} onRetry={() => sourceId && void load(sourceId, query.trim())} />
        ) : docs === null ? (
          <div className="src-skeleton-list" aria-busy="true" aria-label="Loading documents">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="ui-skeleton src-skeleton-line" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            compact
            icon={<FileText />}
            title={searched ? `No documents match “${searched}”` : "Nothing indexed yet"}
            description={
              searched
                ? "Try another title."
                : source?.type === "manual_upload"
                ? "Upload a file or add text to index it here."
                : "Run a sync to index content from this source."
            }
          />
        ) : (
          <>
            <p className="type-caption" aria-live="polite">
              {nextCursor ? `Showing the first ${visible.length.toLocaleString()}` : `${visible.length.toLocaleString()}`} document
              {visible.length === 1 && !nextCursor ? "" : "s"}
              {searched ? ` matching “${searched}”` : ""}. Items shared with specific people in {toolName || "their tool"} are listed only for them and for whoever connected this source.
            </p>
            <div className="ui-table-wrap">
              <table className="ui-table src-doc-table">
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Type</th>
                    <th scope="col">Indexed</th>
                    {canWrite && (
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((doc) => {
                    const deleting = deletingId === doc.id;
                    const access = documentAccessLabel(doc.access);
                    return (
                      <tr key={doc.id} className={deleting ? "is-pending" : undefined}>
                        <td>
                          <div className="src-doc-title" title={doc.title}>
                            {doc.title}
                          </div>
                          <div
                            className="type-caption"
                            style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 2 }}
                            title={
                              access.restricted
                                ? `Shared with specific people in ${toolName}. Only they (matched by email or connected account) and the person who connected this source see it in Corely.`
                                : "Anyone who can see this source can get answers from it."
                            }
                          >
                            {access.restricted ? <Lock size={12} aria-hidden="true" /> : <Users size={12} aria-hidden="true" />}
                            <span>{access.label}</span>
                          </div>
                        </td>
                        <td>
                          <span className="ui-badge ui-badge--neutral">{fileTypeLabel(doc.fileType)}</span>
                        </td>
                        <td className="type-caption src-nowrap">{new Date(doc.indexedAt ?? doc.updatedAt).toLocaleDateString()}</td>
                        {canWrite && (
                          <td className="src-doc-table__action">
                            <button
                              type="button"
                              className="src-danger-icon-btn"
                              onClick={() => void remove(doc)}
                              disabled={deleting}
                              aria-label={`Delete ${doc.title}`}
                              title="Delete document"
                            >
                              {deleting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {(nextCursor || moreError) && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                {moreError && <p className="type-caption" role="alert">{moreError}</p>}
                <button
                  type="button"
                  className="ui-btn ui-btn--secondary ui-btn--sm"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  aria-busy={loadingMore}
                >
                  {loadingMore ? (
                    <>
                      <Loader2 className="animate-spin" aria-hidden="true" /> Loading…
                    </>
                  ) : moreError ? (
                    "Try again"
                  ) : (
                    "Show more"
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Loader2, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { sourceTypeLabel, type Source } from "./source-utils";

interface ManageDoc {
  id: string;
  title: string;
  fileType: string | null;
  indexedAt: string | null;
  updatedAt: string;
}

const PAGE_SIZE = 25;

function fileTypeLabel(t: string | null) {
  if (!t) return "File";
  if (t === "manual_upload") return "Manual";
  return t.replace(/_/g, " ").toUpperCase();
}

/**
 * Documents indexed under one source: search, page through, delete (with
 * confirmation), and add a plain-text document by hand.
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
  const [page, setPage] = useState(1);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [fileType, setFileType] = useState("manual_upload");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const sourceId = source?.id ?? null;
  const toolName = source ? sourceTypeLabel(source.type) : "";

  const load = useCallback(async (id: string) => {
    setDocs(null);
    setLoadError(null);
    try {
      const data = await apiFetch<{ documents?: ManageDoc[] }>(`/api/documents?sourceId=${encodeURIComponent(id)}`);
      setDocs(data?.documents ?? []);
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load the documents for this source."));
    }
  }, []);

  useEffect(() => {
    if (!sourceId) return;
    setQuery("");
    setPage(1);
    setAdding(false);
    void load(sourceId);
  }, [sourceId, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (docs ?? []).filter((d) => !q || d.title.toLowerCase().includes(q));
  }, [docs, query]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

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
      if (data?.document) setDocs((prev) => [data.document, ...(prev ?? [])]);
      if (data?.warning) toast.warning(`“${title.trim()}” was saved with a problem`, { description: data.warning });
      else toast.success(`Indexed “${title.trim()}”`);
      setTitle("");
      setContent("");
      setAdding(false);
      setPage(1);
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
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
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
          <ErrorState title="Couldn't load documents" message={loadError} onRetry={() => sourceId && void load(sourceId)} />
        ) : docs === null ? (
          <div className="src-skeleton-list" aria-busy="true" aria-label="Loading documents">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="ui-skeleton src-skeleton-line" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={<FileText />}
            title={query.trim() ? `No documents match “${query}”` : "Nothing indexed yet"}
            description={
              query.trim()
                ? "Try another title."
                : source?.type === "manual_upload"
                ? "Upload a file or add text to index it here."
                : "Run a sync to index content from this source."
            }
          />
        ) : (
          <>
            <p className="type-caption" aria-live="polite">
              {filtered.length.toLocaleString()} document{filtered.length === 1 ? "" : "s"}
              {query.trim() ? ` matching “${query}”` : ""}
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
                    return (
                      <tr key={doc.id} className={deleting ? "is-pending" : undefined}>
                        <td>
                          <div className="src-doc-title" title={doc.title}>
                            {doc.title}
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
            <Pagination page={currentPage} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
          </>
        )}
      </div>
    </Dialog>
  );
}

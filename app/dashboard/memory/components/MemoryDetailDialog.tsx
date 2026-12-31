"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ExternalLink, FolderKanban, History, Lock, MessageSquare, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { askHref, memoryQuestion } from "@/lib/ask-links";
import { Dialog } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import type { MemoryHistory, MemoryItem } from "../types";
import { CategoryChip } from "./categories";
import { MemoryOrigin } from "./MemoryOrigin";

export function statusLabel(status: string) {
  return status === "superseded" ? "Superseded" : status === "archived" ? "Archived" : "In force";
}

/** Decisions on the same topic and the supersede chain, newest first. */
function DecisionHistory({ memory, onOpen }: { memory: MemoryItem; onOpen: (id: string) => void }) {
  const [data, setData] = useState<MemoryHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    apiFetch<MemoryHistory>(`/api/memory/${memory.id}/history`)
      .then((d) => alive && setData(d))
      .catch((err) => alive && setError(errorMessage(err, "Couldn't load the history.")));
    return () => {
      alive = false;
    };
  }, [memory.id, attempt]);

  if (error) return <ErrorState compact title="Couldn't load the decision history" message={error} onRetry={() => setAttempt((a) => a + 1)} />;
  if (!data) return <div className="ui-skeleton mem-history-skeleton" aria-label="Loading history" />;
  if (data.entries.length <= 1 && data.hidden === 0) {
    return <p className="type-caption">No other decisions on {data.topic ? `“${data.topic}”` : "this topic"} yet.</p>;
  }
  return (
    <>
      <ol className="mem-history" aria-label={`Decisions on ${data.topic ?? "this topic"}, newest first`}>
        {data.entries.map((e) => (
          <li key={e.id} className={`mem-history__item${e.id === memory.id ? " mem-history__item--current" : ""}`}>
            <span className="mem-history__dot" aria-hidden="true" />
            <div className="mem-history__body">
              <div className="mem-history__top">
                {e.id === memory.id ? (
                  <span className="mem-history__title">{e.title}</span>
                ) : (
                  <button type="button" className="mem-history__title mem-history__open" onClick={() => onOpen(e.id)}>
                    {e.title}
                  </button>
                )}
                <StatusBadge tone={e.status === "active" ? "success" : "neutral"}>{statusLabel(e.status)}</StatusBadge>
              </div>
              <span className="type-caption">
                {format(new Date(e.occurredAt), "d MMM yyyy")} · {e.sourceDocument?.title ?? e.sourceName}
              </span>
            </div>
          </li>
        ))}
      </ol>
      {data.hidden > 0 && (
        <p className="type-caption">
          {data.hidden} related decision{data.hidden === 1 ? " is" : "s are"} in documents you can&apos;t open.
        </p>
      )}
    </>
  );
}

/** Full view of one memory, with its provenance, decision history and (for writers) edit and delete. */
export function MemoryDetailDialog({
  memory,
  canWrite,
  onClose,
  onEdit,
  onDelete,
  onRestore,
  onOpenOther,
}: {
  memory: MemoryItem | null;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (memory: MemoryItem) => void;
  onDelete: (memory: MemoryItem) => void;
  /** Put a superseded or archived memory back in force. */
  onRestore: (memory: MemoryItem) => void;
  /** Open another memory from the history. */
  onOpenOther: (id: string) => void;
}) {
  const showHistory = memory && (memory.category === "decision" || memory.type === "decision" || memory.status === "superseded");

  return (
    <Dialog
      open={memory !== null}
      onClose={onClose}
      size="md"
      title={memory?.title ?? ""}
      description={
        memory ? (
          <span className="mem-detail-meta">
            <CategoryChip category={memory.category} />
            <StatusBadge tone={memory.status === "active" ? "success" : "neutral"}>{statusLabel(memory.status)}</StatusBadge>
            {memory.visibility === "private" && (
              <span className="ui-badge ui-badge--neutral"><Lock size={12} aria-hidden="true" /> Only you</span>
            )}
            <span>Saved {format(new Date(memory.createdAt), "d MMM yyyy, HH:mm")}</span>
          </span>
        ) : undefined
      }
      footer={
        memory && (
          <>
            {canWrite && (
              <button type="button" className="ui-btn ui-btn--destructive mem-detail-delete" onClick={() => onDelete(memory)}>
                <Trash2 /> Delete
              </button>
            )}
            <button type="button" className="ui-btn ui-btn--secondary mem-detail-close" onClick={onClose}>
              Close
            </button>
            <Link href={askHref(memoryQuestion(memory))} className="ui-btn ui-btn--secondary">
              <MessageSquare /> Ask about this
            </Link>
            {canWrite && memory.status !== "active" && (
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => onRestore(memory)}>
                <RotateCcw /> Put back in force
              </button>
            )}
            {canWrite && (
              <button type="button" className="ui-btn ui-btn--primary" onClick={() => onEdit(memory)}>
                <Pencil /> Edit
              </button>
            )}
          </>
        )
      }
    >
      {memory && (
        <div className="mem-detail">
          {memory.status === "superseded" && (
            <p className="mem-detail-notice" role="note">
              A newer decision on this topic replaced this one. Noviant no longer uses it in answers.
            </p>
          )}
          <div className="mem-detail-content">{memory.content}</div>

          <dl className="mem-detail-facts">
            <dt>From</dt>
            <dd><MemoryOrigin item={memory} size={22} /></dd>

            {memory.topic && (
              <>
                <dt>Topic</dt>
                <dd>{memory.topic}</dd>
              </>
            )}

            {memory.sourceDocument && (
              <>
                <dt>Document</dt>
                <dd>
                  {memory.sourceDocument.url ? (
                    <a className="mem-detail-link" href={memory.sourceDocument.url} target="_blank" rel="noopener noreferrer">
                      {memory.sourceDocument.title} <ExternalLink size={12} aria-hidden="true" />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ) : (
                    memory.sourceDocument.title
                  )}
                </dd>
              </>
            )}

            {memory.project && (
              <>
                <dt>Project</dt>
                <dd>
                  <Link className="mem-detail-link" href={`/dashboard/projects/${memory.project.id}`}>
                    <FolderKanban size={12} aria-hidden="true" /> {memory.project.name}
                  </Link>
                </dd>
              </>
            )}

            {memory.occurredAt && (
              <>
                <dt>Happened</dt>
                <dd>{format(new Date(memory.occurredAt), "d MMM yyyy")}</dd>
              </>
            )}

            {memory.extracted && memory.confidence !== null && (
              <>
                <dt>Confidence</dt>
                <dd>{Math.round(memory.confidence * 100)}% · extracted by Noviant</dd>
              </>
            )}
          </dl>

          {memory.badges.length > 0 && (
            <div className="mem-badge-list" aria-label="Tags">
              {memory.badges.map((b) => (
                <span key={b} className="ui-badge ui-badge--neutral">{b}</span>
              ))}
            </div>
          )}

          {showHistory && (
            <section className="mem-history-wrap" aria-labelledby="mem-history-title">
              <h3 id="mem-history-title" className="mem-history-heading">
                <History size={14} aria-hidden="true" /> Decision history
              </h3>
              <DecisionHistory memory={memory} onOpen={onOpenOther} />
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

"use client";

import Link from "next/link";
import { format } from "date-fns";
import { ExternalLink, FolderKanban, Pencil, Trash2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import type { MemoryItem } from "../types";
import { categoryMeta } from "./categories";
import { MemoryOrigin } from "./MemoryOrigin";

/** Full view of one memory, with its provenance and (for writers) edit and delete. */
export function MemoryDetailDialog({
  memory,
  canWrite,
  onClose,
  onEdit,
  onDelete,
}: {
  memory: MemoryItem | null;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (memory: MemoryItem) => void;
  onDelete: (memory: MemoryItem) => void;
}) {
  const meta = memory ? categoryMeta(memory.category) : null;

  return (
    <Dialog
      open={memory !== null}
      onClose={onClose}
      size="md"
      title={memory?.title ?? ""}
      description={
        memory ? (
          <span className="mem-detail-meta">
            <span className="ui-badge ui-badge--neutral">{meta?.label}</span>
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
          <div className="mem-detail-content">{memory.content}</div>

          <dl className="mem-detail-facts">
            <dt>From</dt>
            <dd><MemoryOrigin item={memory} size={22} /></dd>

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
          </dl>

          {memory.badges.length > 0 && (
            <div className="mem-badge-list" aria-label="Tags">
              {memory.badges.map((b) => (
                <span key={b} className="ui-badge ui-badge--neutral">{b}</span>
              ))}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

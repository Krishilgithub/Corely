"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, FileText, Loader2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";

interface HistoryEntry {
  id: string;
  type: string;
  status: "success" | "error" | "running";
  description: string;
  timestamp: string | null;
  itemsIndexed: number | null;
}

interface RecentDocument {
  id: string;
  title: string;
  indexedAt: string | null;
}

interface SyncHistoryData {
  source: { id: string; name: string; type: string; status: string; itemsIndexed: number; lastSyncedAt: string | null };
  history: HistoryEntry[];
  recentDocuments: RecentDocument[];
}

/**
 * The latest sync result and the most recently indexed documents of one source,
 * from GET /api/sources/:id/history. Only the latest result is stored, so that is
 * all this shows.
 */
export default function SyncHistoryModal({ sourceId, onClose }: { sourceId: string | null; onClose: () => void }) {
  const [data, setData] = useState<SyncHistoryData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (id: string) => {
    setData(null);
    setError(null);
    try {
      setData(await apiFetch<SyncHistoryData>(`/api/sources/${id}/history`));
    } catch (err) {
      setError(errorMessage(err, "Couldn't load the sync status."));
    }
  }, []);

  useEffect(() => {
    if (sourceId) void load(sourceId);
  }, [sourceId, load]);

  return (
    <Dialog
      open={sourceId !== null}
      onClose={onClose}
      size="md"
      title="Sync status"
      description={data ? `Last sync and recently indexed documents for ${data.source.name}.` : undefined}
    >
      {error ? (
        <ErrorState title="Couldn't load sync status" message={error} onRetry={() => sourceId && void load(sourceId)} />
      ) : !data ? (
        <div className="src-skeleton-list" aria-busy="true" aria-label="Loading sync status">
          {[1, 2, 3].map((i) => (
            <div key={i} className="ui-skeleton src-skeleton-line" />
          ))}
        </div>
      ) : (
        <div className="src-history">
          <section className="src-history-section" aria-labelledby="src-history-last">
            <h3 id="src-history-last" className="type-label">
              Last sync
            </h3>
            {data.history.length === 0 ? (
              <p className="type-caption">This source hasn&apos;t been synced yet.</p>
            ) : (
              <ul className="src-history-list">
                {data.history.map((event, idx) => (
                  <li key={event.id || idx} className="src-history-item">
                    <span className="src-history-item__icon">
                      {event.status === "success" ? (
                        <CheckCircle2 size={16} className="src-icon-success" aria-label="Finished" />
                      ) : event.status === "error" ? (
                        <AlertCircle size={16} className="src-icon-error" aria-label="Failed" />
                      ) : (
                        <Loader2 size={16} className="animate-spin src-spinner" aria-label="Running" />
                      )}
                    </span>
                    <div className="src-history-item__text">
                      <p className="type-body src-history-item__desc">{event.description}</p>
                      {event.timestamp && (
                        <p className="type-caption src-history-item__time">
                          <Clock size={12} aria-hidden="true" />
                          {new Date(event.timestamp).toLocaleString()}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="type-caption">Noviant keeps only the latest sync result, not a log of every run.</p>
          </section>

          <section className="src-history-section" aria-labelledby="src-history-docs">
            <h3 id="src-history-docs" className="type-label">
              Recently indexed documents
            </h3>
            {data.recentDocuments.length === 0 ? (
              <p className="type-caption">No documents indexed yet.</p>
            ) : (
              <ul className="src-history-list">
                {data.recentDocuments.map((doc) => (
                  <li key={doc.id} className="src-history-item src-history-item--center">
                    <span className="src-glyph-tile src-glyph-tile--sm" aria-hidden="true">
                      <FileText size={16} />
                    </span>
                    <div className="src-history-item__text">
                      <p className="type-body src-truncate" title={doc.title}>
                        {doc.title}
                      </p>
                      {doc.indexedAt && <p className="type-caption">{new Date(doc.indexedAt).toLocaleString()}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}

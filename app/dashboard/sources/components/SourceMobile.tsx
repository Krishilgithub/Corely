"use client";

import {
  AlertCircle,
  Copy,
  FileText,
  History,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PlugZap,
  RefreshCw,
  Settings2,
  Trash2,
  Unplug,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { askHref, sourceQuestion } from "@/lib/ask-links";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge } from "@/components/ui/status-badge";
import { haptic } from "@/lib/mobile";
import { connectorFor } from "./catalog";
import type { SourceActions } from "./SourceItem";
import { DISPLAY_STATUS, displayStatus, formatRelative, isLearningPaused, isSyncable, sourceAccount, visibilityLabel, type Source } from "./source-utils";

/**
 * Phone version of a source: one card-like row with logo, name, status, items and last sync.
 * The whole row opens the source (settings for writers, documents for readers); the "⋯"
 * button beside it opens the action sheet.
 */
export function SourceCompactRow({
  source,
  canWrite,
  syncStarting,
  onOpen,
  onMore,
}: {
  source: Source;
  canWrite: boolean;
  syncStarting: boolean;
  onOpen: (s: Source) => void;
  onMore: (s: Source) => void;
}) {
  const status = displayStatus(source);
  const meta = DISPLAY_STATUS[status];
  const failed = status === "error" || status === "stalled";
  const busy = status === "syncing" || syncStarting;
  const items = `${source.itemsIndexed.toLocaleString()} item${source.itemsIndexed === 1 ? "" : "s"}`;
  // The badge already says the status, so the facts line only adds when the last sync finished.
  const synced = status !== "uploads" && status !== "never" && source.lastSyncedAt ? `${items} · ${formatRelative(source.lastSyncedAt)}` : items;
  const facts = isLearningPaused(source) ? `${synced} · Learning paused` : synced;

  return (
    <li className="src-m-row">
      <button
        type="button"
        className="src-m-row__main press"
        onClick={() => onOpen(source)}
        aria-label={`${source.name}, ${meta.label}, ${items}. ${canWrite ? "Open settings" : "View documents"}`}
      >
        <SourceLogo type={source.type} size={22} tileSize={40} />
        <span className="src-m-row__text">
          <span className="src-m-row__name">{source.name}</span>
          <span className="src-m-row__meta">
            <StatusBadge tone={meta.tone} dot={!busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
              {busy && status !== "syncing" ? "Starting…" : meta.label}
            </StatusBadge>
            <span className="src-m-row__facts">
              {facts}
            </span>
          </span>
          {failed && (
            <span className="src-m-row__error">
              <AlertCircle aria-hidden="true" />
              <span>
                {status === "stalled"
                  ? "This sync hasn't reported progress for over 15 minutes."
                  : source.errorMessage || "The last sync failed without an error message."}
              </span>
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="src-m-row__more press"
        aria-label={`Actions for ${source.name}`}
        aria-haspopup="dialog"
        onClick={() => {
          haptic();
          onMore(source);
        }}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
    </li>
  );
}

/**
 * Phone action sheet for one source (replaces the "⋯" dropdown): sync, upload, settings,
 * status, documents, reconnect and, last and in red, disconnect.
 */
export function SourceActionSheet({
  source,
  canWrite,
  syncStarting,
  actions,
  onClose,
}: {
  source: Source | null;
  canWrite: boolean;
  syncStarting: boolean;
  actions: SourceActions;
  onClose: () => void;
}) {
  // Per source: the server says what this person may do with it (GET /api/sources).
  const manage = canWrite && (source?.canManage ?? true);
  const changeAccess = source?.canChangeVisibility ?? manage;
  const status = source ? displayStatus(source) : "never";
  const meta = DISPLAY_STATUS[status];
  const connector = source ? connectorFor(source.type) : undefined;
  const syncable = source ? isSyncable(source.type) : false;
  const isUploads = status === "uploads";
  const failed = status === "error" || status === "stalled";
  const busy = status === "syncing" || syncStarting;

  const router = useRouter();
  // Close the sheet first, then run the action (which may open another sheet or a confirm).
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };

  return (
    <Dialog
      open={source !== null}
      onClose={onClose}
      size="sm"
      className="src-sheet"
      title={source?.name ?? ""}
      description={source ? `${sourceAccount(source)} · ${meta.label}` : undefined}
    >
      {source && (
        <div className="src-sheet__body">
          {failed && (
            <p className="src-source__error src-sheet__error" role="status">
              <AlertCircle aria-hidden="true" />
              <span>
                {status === "stalled"
                  ? "This sync hasn't reported progress for over 15 minutes and has probably stopped."
                  : source.errorMessage || "The last sync failed without an error message."}
              </span>
            </p>
          )}

          <ListGroup>
            {manage && syncable && (
              <ListRow
                icon={RefreshCw}
                tone="accent"
                label={busy ? "Syncing…" : status === "never" ? "Run first sync" : failed ? "Retry sync" : "Sync now"}
                hint={busy ? "A sync is already running" : undefined}
                onClick={busy ? undefined : run(() => actions.onSync(source))}
                chevron={false}
              />
            )}
            {manage && isUploads && (
              <ListRow icon={Upload} tone="blue" label="Upload file" chevron={false} onClick={run(actions.onUpload)} />
            )}
            {(manage || changeAccess) && (
              <ListRow
                icon={Settings2}
                tone="slate"
                label="Settings"
                value={visibilityLabel(source)}
                hint={connector?.scope && manage ? "Who can see it and what to index" : "Who can see it"}
                onClick={run(() => actions.onSettings(source, "access"))}
              />
            )}
            {source.itemsIndexed > 0 && (
              <ListRow
                icon={MessageSquare}
                tone="accent"
                label="Ask about this source"
                onClick={run(() => router.push(askHref(sourceQuestion(source), { sourceId: source.id })))}
              />
            )}
            <ListRow icon={History} tone="violet" label="Sync status" onClick={run(() => actions.onHistory(source))} />
            <ListRow
              icon={FileText}
              tone="blue"
              label={manage ? "Manage documents" : "View documents"}
              value={source.itemsIndexed.toLocaleString()}
              onClick={run(() => actions.onDocuments(source))}
            />
            {manage && source.type === "google_drive" && (
              <ListRow icon={Copy} tone="teal" label="Add another folder" onClick={run(() => actions.onDuplicate(source))} />
            )}
            {manage && failed && connector && (
              <ListRow
                icon={PlugZap}
                tone="amber"
                label={`Reconnect ${connector.name}`}
                hint="Sign in again to restore access"
                onClick={run(() => actions.onReconnect(source))}
              />
            )}
          </ListGroup>

          {manage && (
            <ListGroup>
              <ListRow
                icon={isUploads ? Trash2 : Unplug}
                tone="red"
                destructive
                chevron={false}
                label={isUploads ? "Delete uploads" : "Disconnect"}
                onClick={run(() => actions.onDisconnect(source))}
              />
            </ListGroup>
          )}
        </div>
      )}
    </Dialog>
  );
}

const UPLOAD_TYPES = ["PDF", "DOC", "DOCX", "TXT", "MD", "CSV", "JSON"];

/**
 * "Upload a file" sheet. Browsers only open the file picker from a tap, so a deep link
 * (?upload=1) or the phone top bar opens this sheet and its button opens the picker.
 */
export function UploadSheet({ open, onClose, onChoose }: { open: boolean; onClose: () => void; onChoose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Upload a file"
      description="Noviant reads the file, indexes its text and adds it to the Manual Uploads source, so you can ask questions about it."
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            onClick={() => {
              onChoose();
              onClose();
            }}
          >
            <Upload aria-hidden="true" /> Choose file
          </button>
        </>
      }
    >
      <div className="src-upload-sheet">
        <SourceLogo type="manual_upload" size={22} tileSize={48} />
        <div className="src-upload-sheet__text">
          <span className="type-label">Supported formats</span>
          <ul className="src-upload-sheet__types" aria-label="Supported formats">
            {UPLOAD_TYPES.map((t) => (
              <li key={t} className="ui-badge ui-badge--neutral">
                {t}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Dialog>
  );
}

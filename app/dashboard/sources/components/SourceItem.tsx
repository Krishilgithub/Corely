"use client";

import { useRouter } from "next/navigation";
import { AlertCircle, Copy, FileText, History, Loader2, MessageSquare, PlugZap, RefreshCw, Settings2, Trash2, Upload, Unplug } from "lucide-react";
import { trackSpotlight } from "@/components/ui/fx";
import { StatusBadge } from "@/components/ui/status-badge";
import { SourceLogo } from "@/components/ui/source-logo";
import { askHref, sourceQuestion } from "@/lib/ask-links";
import { connectorFor } from "./catalog";
import { RowMenu, type RowMenuItem } from "./RowMenu";
import {
  DISPLAY_STATUS,
  VISIBILITY,
  displayStatus,
  formatDateTime,
  isLearningPaused,
  isSyncable,
  sourceAccount,
  visibilityLabel,
  visibilityOf,
  type Source,
} from "./source-utils";

export interface SourceActions {
  onSync: (s: Source) => void;
  onSettings: (s: Source, tab: "access" | "scope") => void;
  onHistory: (s: Source) => void;
  onDocuments: (s: Source) => void;
  onDuplicate: (s: Source) => void;
  onDisconnect: (s: Source) => void;
  onReconnect: (s: Source) => void;
  onUpload: () => void;
}

/** One source, as a card (grid view) or a row (list view). */
export function SourceItem({
  source,
  mode,
  canWrite,
  syncStarting,
  actions,
}: {
  source: Source;
  mode: "card" | "row";
  canWrite: boolean;
  /** A Sync now request for this source is in flight. */
  syncStarting: boolean;
  actions: SourceActions;
}) {
  // Per source: the server says what this person may do with it (GET /api/sources).
  const manage = canWrite && (source.canManage ?? true);
  const changeAccess = source.canChangeVisibility ?? manage;
  const status = displayStatus(source);
  const meta = DISPLAY_STATUS[status];
  const visibility = VISIBILITY[visibilityOf(source)];
  const accessLabel = visibilityLabel(source);
  const accessTitle = `${visibility.description}${source.ownerName && !source.isOwner ? ` Connected by ${source.ownerName}.` : ""}`;
  const connector = connectorFor(source.type);
  const syncable = isSyncable(source.type);
  const isUploads = status === "uploads";
  const busy = status === "syncing" || syncStarting;

  const router = useRouter();
  const menu: RowMenuItem[] = [];
  if (source.itemsIndexed > 0) {
    menu.push({
      label: "Ask about this source",
      icon: <MessageSquare aria-hidden="true" />,
      onSelect: () => router.push(askHref(sourceQuestion(source), { sourceId: source.id })),
    });
    menu.push({ kind: "divider" });
  }
  if (manage || changeAccess) {
    menu.push({
      label: connector?.scope && manage ? "Access and scope" : "Access settings",
      icon: <Settings2 aria-hidden="true" />,
      onSelect: () => actions.onSettings(source, "access"),
    });
  }
  menu.push({
    label: "Sync status",
    icon: <History aria-hidden="true" />,
    onSelect: () => actions.onHistory(source),
  });
  menu.push({
    label: manage ? "Manage documents" : "View documents",
    icon: <FileText aria-hidden="true" />,
    onSelect: () => actions.onDocuments(source),
  });
  if (manage && source.type === "google_drive") {
    menu.push({
      label: "Add another folder",
      icon: <Copy aria-hidden="true" />,
      onSelect: () => actions.onDuplicate(source),
    });
  }
  if (manage) {
    menu.push({ kind: "divider" });
    menu.push({
      label: isUploads ? "Delete uploads" : "Disconnect source",
      icon: isUploads ? <Trash2 aria-hidden="true" /> : <Unplug aria-hidden="true" />,
      danger: true,
      onSelect: () => actions.onDisconnect(source),
    });
  }

  const failed = status === "error" || status === "stalled";

  return (
    <li
      className={`src-source ${mode === "row" ? "src-source--row" : "src-source--card fx-spotlight"}`}
      data-status={status}
      onPointerMove={mode === "card" ? trackSpotlight : undefined}
    >
      {/* Identity */}
      <div className="src-source__id">
        <SourceLogo type={source.type} size={22} tileSize={40} />
        <div className="src-source__text">
          <h3 className="src-source__name" title={source.name}>
            {source.name}
          </h3>
          <div className="src-source__type">{sourceAccount(source)}</div>
          {isLearningPaused(source) && (
            <div className="src-source__badges">
              {manage ? (
                <button
                  type="button"
                  className="ui-badge ui-badge--warning src-access-btn"
                  title="Noviant doesn't learn memories from this source. Search and answers still use it. Select to change."
                  aria-label={`Learning paused for ${source.name}. Change in settings`}
                  onClick={() => actions.onSettings(source, "access")}
                >
                  Learning paused
                </button>
              ) : (
                <span className="ui-badge ui-badge--warning" title="Noviant doesn't learn memories from this source. Search and answers still use it.">
                  Learning paused
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <RowMenu label={`More options for ${source.name}`} items={menu} />

      {/* Failure: the real message plus a way out */}
      {failed && (
        <div className="src-source__error" role="status">
          <AlertCircle aria-hidden="true" />
          <div className="src-source__error-body">
            <span>
              {status === "stalled"
                ? "This sync hasn't reported progress for over 15 minutes and has probably stopped."
                : source.errorMessage || "The last sync failed without an error message."}
            </span>
            {/* Retrying is the card's main button below; here only the way to fix access. */}
            {manage && syncable && connector && (
              <button type="button" className="src-source__error-link" onClick={() => actions.onReconnect(source)}>
                <PlugZap aria-hidden="true" /> Reconnect {connector.name}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Facts: status, items, last sync, access */}
      <dl className="src-source__meta">
        <div className="src-source__cell src-source__status">
          <dt className="src-source__label">Status</dt>
          <dd>
            <StatusBadge tone={meta.tone} dot={status !== "syncing"}>
              {status === "syncing" && <Loader2 className="animate-spin" aria-hidden="true" />}
              {meta.label}
            </StatusBadge>
          </dd>
        </div>
        <div className="src-source__cell src-source__count">
          <dt className="src-source__label">Indexed</dt>
          <dd className="src-source__value">{source.itemsIndexed.toLocaleString()}</dd>
        </div>
        <div className="src-source__cell src-source__synced">
          <dt className="src-source__label">Last synced</dt>
          <dd className="src-source__caption">
            {isUploads ? "Indexed on upload" : status === "never" ? "Never" : formatDateTime(source.lastSyncedAt)}
          </dd>
        </div>
        <div className="src-source__cell src-source__access">
          <dt className="src-source__label">Who can see it</dt>
          <dd>
            {changeAccess ? (
              <button
                type="button"
                className="ui-badge ui-badge--neutral src-access-btn"
                title={`${accessTitle} Select to change.`}
                aria-label={`Visibility: ${accessLabel}. Change who can see ${source.name}`}
                onClick={() => actions.onSettings(source, "access")}
              >
                {accessLabel}
              </button>
            ) : (
              <span className="ui-badge ui-badge--neutral" title={accessTitle}>
                {accessLabel}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {/* Main action */}
      {manage && (syncable || isUploads) && (
        <div className="src-source__sync">
          {isUploads ? (
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={actions.onUpload}>
              <Upload aria-hidden="true" /> Upload file
            </button>
          ) : (
            <button
              type="button"
              className={`ui-btn ui-btn--sm ${status === "never" || failed ? "ui-btn--primary" : "ui-btn--secondary"}`}
              disabled={busy}
              aria-label={busy ? `Syncing ${source.name}` : `Sync ${source.name} now`}
              onClick={() => actions.onSync(source)}
            >
              <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : ""} />
              {busy
                ? "Syncing…"
                : status === "never"
                  ? "Run first sync"
                  : status === "stalled"
                    ? "Sync again"
                    : status === "error"
                      ? "Retry sync"
                      : "Sync now"}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

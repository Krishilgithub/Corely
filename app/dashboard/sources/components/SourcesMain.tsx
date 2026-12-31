"use client";

import { Suspense, useCallback, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { AlertTriangle, Clock, Database, FileText, LayoutGrid, Link2, List, Lock, Plus, RefreshCw, Search, Upload } from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "../../../lib/auth-context";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { usePagedList } from "@/components/ui/use-paged-list";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import type { WellTone } from "@/components/ui/kpi-tile";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile, type StatTone } from "@/components/ui/stat-tile";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../../components/mobile/TopBarActions";
import { UrlParamSync } from "../../components/UrlParamSync";

import { connectorFor } from "./catalog";
import { ConnectDialog } from "./ConnectDialog";
import { DeepLink } from "./DeepLink";
import { ManageDocumentsDialog } from "./ManageDocumentsDialog";
import { SourceItem, type SourceActions } from "./SourceItem";
import { SourceActionSheet, SourceCompactRow, UploadSheet } from "./SourceMobile";
import { SourceSettingsDialog, type SettingsTab } from "./SourceSettingsDialog";
import { useSources } from "./SourcesData";
import SourcesRightSidebar from "./SourcesRightSidebar";
import SyncHistoryModal from "./SyncHistoryModal";
import { displayStatus, formatRelative, sourceTypeLabel, type DisplayStatus, type Source } from "./source-utils";
import { useOAuthResult } from "./useOAuthResult";

export type StatusFilter = "all" | "synced" | "syncing" | "failed" | "never";
const STATUS_FILTERS: StatusFilter[] = ["all", "synced", "syncing", "failed", "never"];
const VIEW_MODES = ["grid", "list"] as const;

const FILTER_MATCH: Record<Exclude<StatusFilter, "all">, DisplayStatus[]> = {
  synced: ["synced"],
  syncing: ["syncing"],
  failed: ["error", "stalled"],
  never: ["never"],
};

const UPLOAD_ACCEPT = ".txt,.md,.csv,.json,.pdf,.doc,.docx";


export default function SourcesMain() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  // Connecting, syncing, uploading, changing access and deleting all need sources:write on the server.
  const canWrite = !authLoading && hasPermission("sources:write");
  const confirm = useConfirm();
  const { sources, loading, loaded, error, refreshing, refresh, watch, patchSource } = useSources();

  const [connectOpen, setConnectOpen] = useState(false);
  const [settings, setSettings] = useState<{ id: string; tab: SettingsTab; setup?: boolean } | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [docsSource, setDocsSource] = useState<Source | null>(null);
  const [syncStarting, setSyncStarting] = useState<Set<string>>(() => new Set());
  // Phones: the action sheet for one source, and the upload sheet.
  const [sheetSource, setSheetSource] = useState<Source | null>(null);
  const [uploadSheetOpen, setUploadSheetOpen] = useState(false);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  const uploadInput = useRef<HTMLInputElement>(null);
  const openUpload = useCallback(() => uploadInput.current?.click(), []);

  // Pull to refresh on phones re-reads the list.
  useRefreshHandler(() => refresh());

  // Create sheet deep links: ?add=1 opens the catalog, ?upload=1 the upload sheet.
  const openDeepLink = useCallback((param: string) => {
    if (param === "add") setConnectOpen(true);
    else if (param === "upload") setUploadSheetOpen(true);
  }, []);

  // ── OAuth callback result (?connected= / ?error=) ─────────────────────────
  const handleConnected = useCallback(
    (provider: string, sourceId: string | null) => {
      const connector = connectorFor(provider);
      const name = connector?.name ?? "Source";
      // Every OAuth callback queues the first sync; watch so the status updates.
      watch(30000);
      void refresh();
      if (sourceId && connector) {
        // Every new source waits a few minutes before its first sync (lib/jobs/source-sync.ts
        // SETUP_WINDOW_MS) so it can be set up first: scope, who sees it and what to skip.
        // Start sync in the sheet starts it at once.
        setSettings({ id: sourceId, tab: connector.scope ? "scope" : "access", setup: true });
        toast.success(`${name} connected`, { description: "Set it up, then start the first sync. Otherwise it starts by itself in a few minutes." });
      } else if (connector) {
        toast.success(`${name} connected`, { description: "The first sync starts in a few minutes. Content appears here as it's indexed." });
      } else {
        toast.success(`${name} connected`, { description: "Choose Sync now on the source to start indexing." });
      }
    },
    [refresh, watch]
  );
  useOAuthResult(handleConnected);

  // ── Actions ───────────────────────────────────────────────────────────────
  const setStarting = (id: string, on: boolean) =>
    setSyncStarting((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const sync = async (source: Source) => {
    setStarting(source.id, true);
    try {
      await apiFetch(`/api/sources/${source.id}/sync`, { method: "POST" });
      patchSource(source.id, { status: "syncing", errorMessage: null, updatedAt: new Date().toISOString() });
      watch(15000);
      toast.success(`Sync started for ${source.name}`);
      void refresh();
    } catch (err) {
      toast.error(`Couldn't start a sync for ${source.name}`, { description: errorMessage(err) });
    } finally {
      setStarting(source.id, false);
    }
  };

  const duplicateDrive = async (source: Source) => {
    try {
      const created = await apiFetch<{ id?: string }>(`/api/sources/${source.id}/duplicate`, { method: "POST" });
      setConnectOpen(false);
      void refresh();
      if (created?.id) setSettings({ id: created.id, tab: "scope" });
      toast.success("Added another Google Drive connection", { description: "Choose its folders, then save to start syncing." });
    } catch (err) {
      toast.error("Couldn't add another Drive folder", { description: errorMessage(err) });
    }
  };

  const disconnect = async (source: Source) => {
    const n = source.itemsIndexed;
    const items = `${n.toLocaleString()} indexed item${n === 1 ? "" : "s"}`;
    const isUploads = source.type === "manual_upload";
    const ok = await confirm({
      title: isUploads ? "Delete all uploaded files?" : `Disconnect ${source.name}?`,
      description: isUploads
        ? `This removes ${items} and their search index from Noviant. This can't be undone.`
        : `This removes ${items}, their search index and the memories learned from them, and deletes the access tokens Noviant stored. Past answers stay, but their citations of it no longer open. To revoke access completely, also remove Noviant in ${sourceTypeLabel(source.type)}'s settings.`,
      confirmLabel: isUploads ? "Delete uploads" : "Disconnect source",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/sources/${source.id}`, { method: "DELETE" });
      toast.success(isUploads ? "Uploaded files deleted" : `${source.name} disconnected`, { description: `Removed ${items}.` });
    } catch (err) {
      toast.error(isUploads ? "Couldn't delete the uploads" : `Couldn't disconnect ${source.name}`, { description: errorMessage(err) });
    } finally {
      void refresh();
    }
  };

  const reconnect = async (source: Source) => {
    const connector = connectorFor(source.type);
    if (!connector) return;
    if (!connector.reconnectUpdatesInPlace) {
      const ok = await confirm({
        title: `Reconnect ${connector.name}?`,
        description: `Connecting again adds a new ${connector.name} source; it doesn't repair this one. Once the new source has synced, disconnect “${source.name}” to remove its old documents.`,
        confirmLabel: `Continue to ${connector.name}`,
      });
      if (!ok) return;
    }
    window.location.href = connector.connectPath;
  };

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset so the same file can be picked again.
    e.target.value = "";
    if (!file) return;
    const id = toast.loading(`Uploading ${file.name}…`);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await apiFetch<{ warning?: string | null }>("/api/sources/upload", { method: "POST", body });
      if (res?.warning) toast.warning(`${file.name} was uploaded with a problem`, { id, description: res.warning });
      else toast.success(`${file.name} uploaded and indexed`, { id });
    } catch (err) {
      toast.error(`Couldn't upload ${file.name}`, { id, description: errorMessage(err) });
    } finally {
      void refresh();
    }
  };

  const actions: SourceActions = {
    onSync: (s) => void sync(s),
    onSettings: (s, tab) => setSettings({ id: s.id, tab }),
    onHistory: (s) => setHistoryId(s.id),
    onDocuments: (s) => setDocsSource(s),
    onDuplicate: (s) => void duplicateDrive(s),
    onDisconnect: (s) => void disconnect(s),
    onReconnect: (s) => void reconnect(s),
    onUpload: openUpload,
  };

  // ── Derived numbers ───────────────────────────────────────────────────────
  const statuses = sources.map((s) => ({ source: s, status: displayStatus(s) }));
  const count = (list: DisplayStatus[]) => statuses.filter((x) => list.includes(x.status)).length;
  const syncedCount = count(["synced"]);
  const syncingCount = count(["syncing"]);
  const failedCount = count(["error", "stalled"]);
  const neverCount = count(["never"]);
  const totalIndexed = sources.reduce((sum, s) => sum + s.itemsIndexed, 0);
  const lastSyncedAt = statuses.reduce<string | null>((latest, { source, status }) => {
    if (status !== "synced" && status !== "error" && status !== "syncing") return latest;
    if (!source.lastSyncedAt) return latest;
    return !latest || new Date(source.lastSyncedAt) > new Date(latest) ? source.lastSyncedAt : latest;
  }, null);

  const filtered = statuses
    .filter(({ status }) => statusFilter === "all" || FILTER_MATCH[statusFilter].includes(status))
    .filter(({ source }) => typeFilter === "all" || source.type === typeFilter)
    .filter(({ source }) => source.name.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    .map(({ source }) => source);

  // Cards sit three or four to a row, so pages hold multiples of 12.
  const paged = usePagedList(filtered, { pageSize: 12, pageSizeOptions: [12, 24, 48, 96], resetKey: `${statusFilter}|${typeFilter}|${searchQuery}` });

  // /dashboard/sources?status=…&view=… — the KPI tiles and the overview rail link to the list filtered
  // to what they count (UrlParamSync applies it, also while the page is open). Keeps the chosen view.
  const listHref = (status: StatusFilter, view: "grid" | "list" = viewMode) => {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (view !== "grid") params.set("view", view);
    const qs = params.toString();
    return `/dashboard/sources${qs ? `?${qs}` : ""}`;
  };

  const kpis: { label: string; value: number | ReactNode; icon: ReactNode; note: string; noteTone?: StatTone; well: WellTone; href: string }[] = [
    {
      label: "Connected sources",
      value: sources.length,
      icon: <Database />,
      note:
        failedCount > 0
          ? `${failedCount} need${failedCount === 1 ? "s" : ""} attention`
          : syncingCount > 0
          ? `${syncingCount} syncing`
          : neverCount > 0
          ? `${neverCount} never synced`
          : sources.length > 0
          ? "No sync errors"
          : "None connected yet",
      noteTone: failedCount > 0 ? "error" : syncingCount > 0 ? "warning" : sources.length > 0 && neverCount === 0 ? "success" : undefined,
      well: "accent",
      href: listHref("all"),
    },
    // The list view has an "Indexed" and a "Last synced" column for every source.
    { label: "Documents indexed", value: totalIndexed, icon: <FileText />, note: "Across all sources", well: "neutral", href: listHref("all", "list") },
    {
      label: "Last sync",
      value: formatRelative(lastSyncedAt),
      icon: <Clock />,
      // The scheduler syncs every source; webhooks and push channels add syncs between runs.
      note: lastSyncedAt ? "Scheduled and on changes" : "No sync has finished yet",
      well: "neutral",
      href: listHref("all", "list"),
    },
    {
      label: "Needs attention",
      value: failedCount,
      icon: <AlertTriangle />,
      note: failedCount > 0 ? "Failed or stalled syncs" : "No sync errors",
      noteTone: failedCount > 0 ? "error" : "success",
      well: failedCount > 0 ? "warning" : "muted",
      href: listHref("failed"),
    },
  ];

  const typeOptions = Array.from(new Set(sources.map((s) => s.type))).map((type) => ({
    value: type,
    label: sourceTypeLabel(type),
    icon: <SourceLogo type={type} size={14} tileSize={20} />,
  }));

  const rowMode = viewMode === "list";

  return (
    <div className="src-page">
      <input
        ref={uploadInput}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={upload}
        accept={UPLOAD_ACCEPT}
      />

      {/* ── Header ─────────────────────────────────────────── */}
      <PageHeader
        eyebrow="Knowledge"
        title="Sources"
        description="Connect your tools, choose who can see them, and keep their content in sync."
        actions={
          <>
            <button
              type="button"
              className="ui-icon-btn src-hide-compact"
              onClick={() => void refresh()}
              disabled={refreshing}
              title="Refresh"
              aria-label="Refresh sources"
            >
              <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
            </button>
            {canWrite && (
              <>
                <button type="button" className="ui-btn ui-btn--secondary src-hide-compact" onClick={openUpload}>
                  <Upload aria-hidden="true" /> Upload file
                </button>
                <button type="button" className="ui-btn ui-btn--primary src-add-btn" onClick={() => setConnectOpen(true)}>
                  <Plus aria-hidden="true" /> Add source
                </button>
              </>
            )}
          </>
        }
      />

      {/* Phones: refresh and upload sit in the top bar. */}
      <TopBarActions>
        <button
          type="button"
          className="mtb-icon-btn press"
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label="Refresh sources"
        >
          <RefreshCw size={20} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
        </button>
        {canWrite && (
          <button type="button" className="mtb-icon-btn press" onClick={() => setUploadSheetOpen(true)} aria-label="Upload file">
            <Upload size={20} aria-hidden="true" />
          </button>
        )}
      </TopBarActions>

      {!authLoading && !canWrite && (
        <p className="src-readonly" role="note">
          <Lock aria-hidden="true" />
          <span>
            You can view sources and their documents. Connecting, syncing, uploading, changing who can see a source and
            disconnecting need the “Connect and manage sources” permission. Ask a workspace admin.
          </span>
        </p>
      )}

      {/* ── KPI tiles ─────────────────────────────────────── */}
      <div className="src-kpi-grid">
        {kpis.map((k) => (
          <StatTile
            key={k.label}
            className="src-kpi"
            icon={k.icon}
            well={k.well}
            label={k.label}
            value={loaded ? k.value : "—"}
            note={loaded ? k.note : undefined}
            noteTone={k.noteTone}
            loading={!loaded && loading}
            href={k.href}
          />
        ))}
      </div>

      {/* List on the left, overview rail on the right (below on narrower screens). */}
      <div className="src-page-grid">
        <div className="src-main">
          {/* ── Filter bar ───────────────────────────────────── */}
          <FilterToolbar
            search={{ value: searchQuery, onChange: setSearchQuery, placeholder: "Search sources" }}
            filters={[
              {
                id: "status",
                label: "Status",
                emptyValue: "all",
                value: statusFilter,
                onChange: (v) => setStatusFilter(v as StatusFilter),
                options: [
                  { value: "synced", label: "Synced", count: syncedCount },
                  { value: "syncing", label: "Syncing", count: syncingCount },
                  { value: "failed", label: "Failed", count: failedCount },
                  { value: "never", label: "Never synced", count: neverCount },
                ],
              },
              {
                id: "type",
                label: "Type",
                emptyValue: "all",
                value: typeFilter,
                onChange: setTypeFilter,
                options: [{ value: "all", label: "All types" }, ...typeOptions],
              },
            ]}
            actions={
              <SegmentedControl
                label="View"
                value={viewMode}
                onChange={setViewMode}
                segments={[
                  { value: "grid", label: <span className="sr-only">Grid view</span>, icon: <LayoutGrid size={16} aria-hidden="true" /> },
                  { value: "list", label: <span className="sr-only">List view</span>, icon: <List size={16} aria-hidden="true" /> },
                ]}
              />
            }
          />

          {/* ── Source list ──────────────────────────────────── */}
          <h2 className="sr-only">Connected sources</h2>

          {!loaded && loading && (
            <div className="src-skeleton-list" aria-busy="true" aria-label="Loading sources">
              {[1, 2, 3].map((i) => (
                <div key={i} className="ui-skeleton src-skeleton-row" />
              ))}
            </div>
          )}

          {!loaded && !loading && error && (
            <ErrorState title="Couldn't load your sources" message={error} onRetry={() => void refresh()} />
          )}

          {loaded && error && (
            <ErrorState compact title="Couldn't refresh sources" message={`${error} Showing the last list that loaded.`} onRetry={() => void refresh()} />
          )}

          {loaded && sources.length === 0 && (
            <div className="src-empty-box">
              <EmptyState
                icon={<Link2 />}
                title="No sources connected yet"
                description={
                  canWrite
                    ? "Connect a tool or upload a file to start indexing your company's knowledge."
                    : "Ask a workspace admin to connect your team's tools."
                }
                action={
                  canWrite ? (
                    <button type="button" className="ui-btn ui-btn--primary" onClick={() => setConnectOpen(true)}>
                      <Plus aria-hidden="true" /> Add source
                    </button>
                  ) : undefined
                }
              />
            </div>
          )}

          {loaded && sources.length > 0 && filtered.length === 0 && (
            <div className="src-empty-box">
              <EmptyState compact icon={<Search />} title="No sources match these filters" description="Try another status, type or search term." />
            </div>
          )}

          {/* Phones: one tappable row per source; the ⋯ button opens the action sheet. */}
          {loaded && filtered.length > 0 && (
            <ul className="src-m-list" aria-label="Connected sources">
              {paged.pageRows.map((s) => (
                <SourceCompactRow
                  key={s.id}
                  source={s}
                  canWrite={canWrite}
                  syncStarting={syncStarting.has(s.id)}
                  onOpen={(src) =>
                    (canWrite && src.canManage !== false) || src.canChangeVisibility
                      ? setSettings({ id: src.id, tab: "access" })
                      : setDocsSource(src)
                  }
                  onMore={setSheetSource}
                />
              ))}
            </ul>
          )}

          {loaded && filtered.length > 0 && (
            rowMode ? (
              <div className="src-list src-hide-compact">
                <div className="src-list-head" aria-hidden="true">
                  <span className="type-label">Source</span>
                  <span className="type-label">Status</span>
                  <span className="type-label">Indexed</span>
                  <span className="type-label">Last synced</span>
                  <span className="type-label">Who can see it</span>
                  <span className="src-list-head__actions" />
                </div>
                <ul className="src-list__items">
                  {paged.pageRows.map((s) => (
                    <SourceItem key={s.id} source={s} mode="row" canWrite={canWrite} syncStarting={syncStarting.has(s.id)} actions={actions} />
                  ))}
                </ul>
              </div>
            ) : (
              <ul className="src-grid src-hide-compact">
                {paged.pageRows.map((s) => (
                  <SourceItem key={s.id} source={s} mode="card" canWrite={canWrite} syncStarting={syncStarting.has(s.id)} actions={actions} />
                ))}
              </ul>
            )
          )}

          {loaded && filtered.length > 12 && <Pagination {...paged.pagination} noun="sources" />}
          {loaded && filtered.length > 0 && filtered.length <= 12 && (
            <p className="src-list-footer" aria-live="polite">
              Showing {filtered.length} of {sources.length} source{sources.length !== 1 ? "s" : ""}
            </p>
          )}
        </div>
        <SourcesRightSidebar statusHref={(status) => listHref(status)} />
      </div>

      {/* ── Dialogs ──────────────────────────────────────── */}
      <Suspense fallback={null}>
        <DeepLink params={["add", "upload"]} onOpen={openDeepLink} />
      </Suspense>
      <UrlParamSync name="status" value={statusFilter} onChange={setStatusFilter} values={STATUS_FILTERS} defaultValue="all" />
      <UrlParamSync name="view" value={viewMode} onChange={setViewMode} values={VIEW_MODES} defaultValue="grid" />
      {canWrite && <UploadSheet open={uploadSheetOpen} onClose={() => setUploadSheetOpen(false)} onChoose={openUpload} />}
      <SourceActionSheet
        source={sheetSource ? sources.find((s) => s.id === sheetSource.id) ?? sheetSource : null}
        canWrite={canWrite}
        syncStarting={sheetSource ? syncStarting.has(sheetSource.id) : false}
        actions={actions}
        onClose={() => setSheetSource(null)}
      />
      {canWrite && (
        <ConnectDialog
          open={connectOpen}
          onClose={() => setConnectOpen(false)}
          sources={sources}
          onDuplicateDrive={duplicateDrive}
          onUpload={openUpload}
          onDemoConnected={() => {
            watch(15000);
            void refresh();
          }}
        />
      )}
      <SourceSettingsDialog
        sourceId={settings?.id ?? null}
        listed={settings ? sources.find((s) => s.id === settings.id) ?? null : null}
        initialTab={settings?.tab ?? "access"}
        setup={settings?.setup ?? false}
        onClose={() => setSettings(null)}
        onSaved={(syncStarted) => {
          if (syncStarted) watch(15000);
          void refresh();
        }}
      />
      <ManageDocumentsDialog source={docsSource} canWrite={canWrite && docsSource?.canManage !== false} onClose={() => setDocsSource(null)} onChanged={() => void refresh()} />
      <SyncHistoryModal sourceId={historyId} onClose={() => setHistoryId(null)} />
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Folder, GitBranch, Info, Lock, Search } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { connectorFor } from "./catalog";
import { VISIBILITY, sourceAccount, sourceTypeLabel, visibilityOf, type Source, type Visibility } from "./source-utils";

interface DriveFolder {
  id: string;
  name: string;
}

interface Repo {
  id: number | string;
  name: string;
  fullName: string;
  private: boolean;
}

type ScopeItem = { id: string; name: string; hint?: string };
type Tab = "access" | "scope";

/**
 * Per-source settings: who can see the source (every type), and what to index
 * (Google Drive folders, GitHub repositories). Saves through
 * POST /api/sources/:id/config, sending only what changed.
 */
export function SourceSettingsDialog({
  sourceId,
  initialTab,
  onClose,
  onSaved,
}: {
  /** The dialog is open while this is set. */
  sourceId: string | null;
  initialTab: Tab;
  onClose: () => void;
  /** Called after a save. `syncStarted` is true when a new sync was kicked off. */
  onSaved: (syncStarted: boolean) => void;
}) {
  const open = sourceId !== null;
  const [source, setSource] = useState<Source | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab);

  const [visibility, setVisibility] = useState<Visibility>("admins");
  const [scopeMode, setScopeMode] = useState<"all" | "selected">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [initial, setInitial] = useState<{ visibility: Visibility; scopeMode: "all" | "selected"; selected: string[] } | null>(null);

  const [items, setItems] = useState<ScopeItem[] | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const scopeKind = connectorFor(source?.type)?.scope;

  const loadItems = useCallback(async (id: string, kind: "folders" | "repos") => {
    setItemsLoading(true);
    setItemsError(null);
    try {
      if (kind === "folders") {
        const data = await apiFetch<{ folders?: DriveFolder[] }>(`/api/sources/${id}/folders`);
        setItems((data?.folders ?? []).map((f) => ({ id: f.id, name: f.name })));
      } else {
        const repos = await apiFetch<Repo[]>(`/api/sources/${id}/github/repos`);
        setItems((repos ?? []).map((r) => ({ id: r.fullName, name: r.fullName, hint: r.private ? "Private" : undefined })));
      }
    } catch (err) {
      setItemsError(errorMessage(err, kind === "folders" ? "Couldn't load your Drive folders." : "Couldn't load your repositories."));
    } finally {
      setItemsLoading(false);
    }
  }, []);

  const load = useCallback(
    async (id: string) => {
      setSource(null);
      setLoadError(null);
      setItems(null);
      setQuery("");
      try {
        const s = await apiFetch<Source>(`/api/sources/${id}/status`);
        const config = s.config ?? {};
        const vis = visibilityOf(s);
        let ids: string[] = [];
        const kind = connectorFor(s.type)?.scope;
        if (kind === "folders") {
          if (Array.isArray(config.folderIds)) ids = config.folderIds as string[];
          else if (typeof config.folderId === "string") ids = [config.folderId];
        } else if (kind === "repos" && Array.isArray(config.selectedRepos)) {
          ids = config.selectedRepos as string[];
        }
        const mode = ids.length > 0 ? "selected" : "all";
        setSource(s);
        setVisibility(vis);
        setScopeMode(mode);
        setSelected(ids);
        setInitial({ visibility: vis, scopeMode: mode, selected: ids });
        if (kind) void loadItems(id, kind);
      } catch (err) {
        setLoadError(errorMessage(err, "Couldn't load this source's settings."));
      }
    },
    [loadItems]
  );

  useEffect(() => {
    if (!sourceId) return;
    setTab(initialTab);
    void load(sourceId);
  }, [sourceId, initialTab, load]);

  const accessChanged = !!initial && visibility !== initial.visibility;
  // A new Drive or GitHub source waits here for its scope; saving starts its first sync.
  const firstSync = !!source && !!scopeKind && !source.lastSyncedAt && source.status !== "syncing";
  const scopeChanged =
    !!initial &&
    !!scopeKind &&
    (firstSync ||
      scopeMode !== initial.scopeMode ||
      (scopeMode === "selected" &&
        (selected.length !== initial.selected.length || selected.some((id) => !initial.selected.includes(id)))));
  const scopeInvalid = !!scopeKind && scopeMode === "selected" && selected.length === 0;

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => !q || i.name.toLowerCase().includes(q));
  }, [items, query]);

  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = async () => {
    if (!source || !initial) return;
    const body: Record<string, unknown> = {};
    if (accessChanged) body.permissions = visibility;
    if (scopeChanged && scopeKind === "folders") {
      const ids = scopeMode === "all" ? [] : selected;
      // Folder names are stored for display; keep saved names for folders that did not load.
      const savedIds = Array.isArray(source.config?.folderIds) ? (source.config!.folderIds as string[]) : [];
      const savedNames = Array.isArray(source.config?.folderNames) ? (source.config!.folderNames as string[]) : [];
      body.folderIds = ids;
      body.folderNames = ids.map((id) => items?.find((i) => i.id === id)?.name ?? savedNames[savedIds.indexOf(id)] ?? id);
    }
    if (scopeChanged && scopeKind === "repos") {
      body.selectedRepos = scopeMode === "all" ? [] : selected;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/sources/${source.id}/config`, { method: "POST", json: body });
    } catch (err) {
      toast.error("Settings weren't saved", { description: errorMessage(err) });
      setSaving(false);
      return;
    }

    let syncStarted = false;
    if (scopeChanged) {
      try {
        await apiFetch(`/api/sources/${source.id}/sync`, { method: "POST" });
        syncStarted = true;
        toast.success("Settings saved. A new sync has started.");
      } catch (err) {
        toast.error("Settings saved, but the sync didn't start", {
          description: `${errorMessage(err)} Use Sync now to try again.`,
        });
      }
    } else {
      toast.success(`Visibility set to ${VISIBILITY[visibility].label}`, { description: VISIBILITY[visibility].description });
    }
    setSaving(false);
    onSaved(syncStarted);
    onClose();
  };

  const typeName = source ? sourceTypeLabel(source.type) : "";
  const scopeLabel = scopeKind === "repos" ? "repositories" : "folders";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={source ? `${source.name} settings` : "Source settings"}
      description={source ? `Choose who can see this ${typeName} source${scopeKind ? ` and which ${scopeLabel} Corely indexes` : ""}.` : undefined}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            onClick={save}
            disabled={!source || saving || (!accessChanged && !scopeChanged) || scopeInvalid}
            aria-busy={saving}
          >
            {saving ? "Saving…" : scopeChanged ? "Save and sync" : "Save changes"}
          </button>
        </>
      }
    >
      {loadError ? (
        <ErrorState title="Couldn't load settings" message={loadError} onRetry={() => sourceId && void load(sourceId)} />
      ) : !source ? (
        <div className="src-skeleton-list" aria-busy="true" aria-label="Loading settings">
          {[1, 2, 3].map((i) => (
            <div key={i} className="ui-skeleton src-skeleton-row" />
          ))}
        </div>
      ) : (
        <div className="src-settings">
          <div className="src-settings__source">
            <SourceLogo type={source.type} size={18} tileSize={32} />
            <span className="type-body">{sourceAccount(source)}</span>
          </div>

          {scopeKind && (
            <SegmentedControl
              label="Settings section"
              className="src-seg-start"
              value={tab}
              onChange={setTab}
              segments={[
                { value: "access", label: "Who can see it" },
                { value: "scope", label: scopeKind === "repos" ? "Repositories" : "Folders" },
              ]}
            />
          )}

          {tab === "access" && (
            <fieldset className="src-option-list">
              <legend className="type-heading src-legend-title">Who can see this source</legend>
              <p className="type-caption">Controls who gets answers from this source in Ask Corely and search.</p>
              {(["everyone", "admins"] as Visibility[]).map((v) => (
                <label key={v} className={`src-option ${visibility === v ? "is-selected" : ""}`}>
                  <input type="radio" name="src-visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
                  <span className="src-option__text">
                    <span className="type-body src-strong">{VISIBILITY[v].title}</span>
                    <span className="type-caption">{VISIBILITY[v].description}</span>
                  </span>
                </label>
              ))}
              <div className="src-note">
                <Info aria-hidden="true" />
                <p>
                  Visibility applies to the whole source. Corely doesn&apos;t copy {typeName}&apos;s own sharing settings yet, so
                  everything indexed from it is visible to whoever can see this source, even items that are private in {typeName}.
                  {scopeKind ? ` Use the ${scopeKind === "repos" ? "Repositories" : "Folders"} tab to leave content out.` : ""}
                </p>
              </div>
            </fieldset>
          )}

          {tab === "scope" && scopeKind && (
            <fieldset className="src-option-list">
              <legend className="type-heading src-legend-title">What Corely indexes</legend>
              {firstSync && (
                <p className="type-caption">This source hasn&apos;t synced yet. Choose what to index, then save to start the first sync.</p>
              )}
              <label className={`src-option ${scopeMode === "all" ? "is-selected" : ""}`}>
                <input type="radio" name="src-scope" value="all" checked={scopeMode === "all"} onChange={() => setScopeMode("all")} />
                <span className="src-option__text">
                  <span className="type-body src-strong">
                    {scopeKind === "repos" ? "Your 30 most recently updated repositories" : "Everything in this Google Drive"}
                  </span>
                  <span className="type-caption">
                    {scopeKind === "repos"
                      ? "READMEs, issues and pull requests from the repositories you updated most recently."
                      : "All supported files the connected account can open."}
                  </span>
                </span>
              </label>
              <label className={`src-option ${scopeMode === "selected" ? "is-selected" : ""}`}>
                <input type="radio" name="src-scope" value="selected" checked={scopeMode === "selected"} onChange={() => setScopeMode("selected")} />
                <span className="src-option__text">
                  <span className="type-body src-strong">Only the {scopeLabel} I choose</span>
                  <span className="type-caption">
                    {scopeKind === "repos" ? "Index just the repositories you pick below." : "Index the folders you pick below, including their subfolders."}
                  </span>
                </span>
              </label>

              {scopeMode === "selected" && (
                <div className="src-scope-picker">
                  {itemsError ? (
                    <ErrorState
                      compact
                      title={`Couldn't load ${scopeLabel}`}
                      message={itemsError}
                      onRetry={() => void loadItems(source.id, scopeKind)}
                    />
                  ) : itemsLoading || !items ? (
                    <div className="src-skeleton-list" aria-busy="true" aria-label={`Loading ${scopeLabel}`}>
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="ui-skeleton src-skeleton-line" />
                      ))}
                    </div>
                  ) : (
                    <>
                      <div className="src-search src-search--full src-search--sm">
                        <Search aria-hidden="true" />
                        <input
                          type="search"
                          className="ui-input"
                          placeholder={`Search ${scopeLabel}`}
                          aria-label={`Search ${scopeLabel}`}
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      </div>
                      <div className="src-picker" role="group" aria-label={`Choose ${scopeLabel}`}>
                        {filteredItems.length === 0 ? (
                          <p className="src-picker__empty type-caption">
                            {query.trim()
                              ? `No ${scopeLabel} match “${query}”.`
                              : scopeKind === "repos"
                              ? "This GitHub account has no repositories Corely can see."
                              : "This Google Drive has no folders."}
                          </p>
                        ) : (
                          filteredItems.map((item) => {
                            const on = selected.includes(item.id);
                            return (
                              <label key={item.id} className={`src-picker__row ${on ? "is-selected" : ""}`}>
                                <span className="src-picker__name">
                                  {scopeKind === "repos" ? <GitBranch size={16} aria-hidden="true" /> : <Folder size={16} aria-hidden="true" />}
                                  <span>{item.name}</span>
                                  {item.hint && (
                                    <span className="src-picker__hint">
                                      <Lock size={12} aria-hidden="true" /> {item.hint}
                                    </span>
                                  )}
                                </span>
                                <input type="checkbox" className="src-checkbox" checked={on} onChange={() => toggle(item.id)} />
                              </label>
                            );
                          })
                        )}
                      </div>
                      <p className="type-caption" aria-live="polite">
                        {selected.length === 0 ? `Choose at least one of your ${scopeLabel}.` : `${selected.length} selected.`}
                        {scopeKind === "repos" && items.length >= 100 ? " Only your 100 most recently updated repositories are listed." : ""}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className="src-note">
                <Info aria-hidden="true" />
                <p>
                  Saving a new scope starts a sync. Documents already indexed from {scopeLabel} you leave out stay in Corely until
                  you delete them in Manage documents.
                </p>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </Dialog>
  );
}

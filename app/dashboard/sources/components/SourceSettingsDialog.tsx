"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Folder, GitBranch, Info, Lock, Search, ShieldCheck } from "lucide-react";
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
type Role = { id: string; name: string };

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
type Tab = "access" | "scope";

/**
 * Per-source settings: who can see the source (everyone, chosen roles or only its owner),
 * and what to index (Google Drive folders, GitHub repositories). Saves through
 * POST /api/sources/:id/config, sending only what changed. What the caller may change comes
 * from GET /api/sources (`listed`): canChangeVisibility for access, canManage for scope.
 */
export function SourceSettingsDialog({
  sourceId,
  listed,
  initialTab,
  onClose,
  onSaved,
}: {
  /** The dialog is open while this is set. */
  sourceId: string | null;
  /** The source's row from GET /api/sources (visibility, sharedRoleIds, canManage…). */
  listed?: Source | null;
  initialTab: Tab;
  onClose: () => void;
  /** Called after a save. `syncStarted` is true when a new sync was kicked off. */
  onSaved: (syncStarted: boolean) => void;
}) {
  const open = sourceId !== null;
  const [source, setSource] = useState<Source | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab);

  const [visibility, setVisibility] = useState<Visibility>("private");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<"all" | "selected">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [initial, setInitial] = useState<{
    visibility: Visibility;
    roleIds: string[];
    scopeMode: "all" | "selected";
    selected: string[];
  } | null>(null);

  const [items, setItems] = useState<ScopeItem[] | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const canManage = source?.canManage ?? true;
  const canChangeAccess = source?.canChangeVisibility ?? canManage;
  // Scope (folders / repositories) is part of administering the source.
  const scopeKind = canManage ? connectorFor(source?.type)?.scope : undefined;

  const loadRoles = useCallback(async () => {
    setRolesError(null);
    try {
      const data = await apiFetch<Role[]>("/api/teams/roles");
      setRoles((data ?? []).map((r) => ({ id: r.id, name: r.name })));
    } catch (err) {
      setRolesError(errorMessage(err, "Couldn't load the workspace roles."));
    }
  }, []);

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
        const status = await apiFetch<Source>(`/api/sources/${id}/status`);
        // The list row carries the resolved visibility and what this person may do.
        const s: Source = listed && listed.id === id
          ? {
              ...status,
              visibility: listed.visibility,
              sharedRoleIds: listed.sharedRoleIds,
              canManage: listed.canManage,
              canChangeVisibility: listed.canChangeVisibility,
              ownerName: listed.ownerName,
              isOwner: listed.isOwner,
            }
          : status;
        const config = s.config ?? {};
        const vis = visibilityOf(s);
        const shared = s.sharedRoleIds ?? [];
        let ids: string[] = [];
        const kind = s.canManage === false ? undefined : connectorFor(s.type)?.scope;
        if (kind === "folders") {
          if (Array.isArray(config.folderIds)) ids = config.folderIds as string[];
          else if (typeof config.folderId === "string") ids = [config.folderId];
        } else if (kind === "repos" && Array.isArray(config.selectedRepos)) {
          ids = config.selectedRepos as string[];
        }
        const mode = ids.length > 0 ? "selected" : "all";
        setSource(s);
        setVisibility(vis);
        setRoleIds(shared);
        setScopeMode(mode);
        setSelected(ids);
        setInitial({ visibility: vis, roleIds: shared, scopeMode: mode, selected: ids });
        if (kind) void loadItems(id, kind);
        if (s.canChangeVisibility !== false) void loadRoles();
      } catch (err) {
        setLoadError(errorMessage(err, "Couldn't load this source's settings."));
      }
    },
    // `listed` is read once per open; a refresh of the list must not reload the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadItems, loadRoles]
  );

  useEffect(() => {
    if (!sourceId) return;
    setTab(initialTab);
    void load(sourceId);
  }, [sourceId, initialTab, load]);

  const accessChanged =
    !!initial &&
    canChangeAccess &&
    (visibility !== initial.visibility || (visibility === "roles" && !sameSet(roleIds, initial.roleIds)));
  const accessInvalid = canChangeAccess && visibility === "roles" && roleIds.length === 0;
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
  const toggleRole = (id: string) => setRoleIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = async () => {
    if (!source || !initial) return;
    const body: Record<string, unknown> = {};
    if (accessChanged) {
      body.permissions = visibility;
      if (visibility === "roles") body.sharedRoleIds = roleIds;
    }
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
      toast.success(`Visibility set to ${VISIBILITY[visibility].title}`, { description: VISIBILITY[visibility].description });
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
            disabled={!source || saving || (!accessChanged && !scopeChanged) || scopeInvalid || accessInvalid}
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
            <fieldset className="src-option-list" disabled={!canChangeAccess}>
              <legend className="type-heading src-legend-title">Who can see this source</legend>
              <p className="type-caption">
                Controls who gets answers from this source in Ask Corely and search.
                {source.ownerName && !source.isOwner ? ` Connected by ${source.ownerName}.` : ""}
              </p>
              {!canChangeAccess && (
                <p className="type-caption">
                  Only the person who connected it, or an admin who can manage sources, can change this.
                </p>
              )}
              {(["everyone", "roles", "private"] as Visibility[]).map((v) => (
                <label key={v} className={`src-option ${visibility === v ? "is-selected" : ""}`}>
                  <input type="radio" name="src-visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
                  <span className="src-option__text">
                    <span className="type-body src-strong">{VISIBILITY[v].title}</span>
                    <span className="type-caption">{VISIBILITY[v].description}</span>
                  </span>
                </label>
              ))}

              {visibility === "roles" && (
                <div className="src-scope-picker">
                  {rolesError ? (
                    <ErrorState compact title="Couldn't load roles" message={rolesError} onRetry={() => void loadRoles()} />
                  ) : !roles ? (
                    <div className="src-skeleton-list" aria-busy="true" aria-label="Loading roles">
                      {[1, 2].map((i) => (
                        <div key={i} className="ui-skeleton src-skeleton-line" />
                      ))}
                    </div>
                  ) : (
                    <>
                      <div className="src-picker" role="group" aria-label="Roles that can see this source">
                        {roles.length === 0 ? (
                          <p className="src-picker__empty type-caption">This workspace has no roles yet.</p>
                        ) : (
                          roles.map((role) => {
                            const on = roleIds.includes(role.id);
                            return (
                              <label key={role.id} className={`src-picker__row ${on ? "is-selected" : ""}`}>
                                <span className="src-picker__name">
                                  <ShieldCheck size={16} aria-hidden="true" />
                                  <span>{role.name}</span>
                                </span>
                                <input type="checkbox" className="src-checkbox" checked={on} onChange={() => toggleRole(role.id)} />
                              </label>
                            );
                          })
                        )}
                      </div>
                      <p className="type-caption" aria-live="polite">
                        {roleIds.length === 0 ? "Choose at least one role." : `${roleIds.length} ${roleIds.length === 1 ? "role" : "roles"} selected.`}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className="src-note">
                <Info aria-hidden="true" />
                <p>
                  This applies to the whole source. Inside it, items that {typeName} reports as shared with specific people are only
                  shown to those people, matched by their email or a connected account (Profile → Connected accounts). Manage
                  documents shows each item&apos;s access.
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
                    {scopeKind === "repos" ? "Every repository this account can see" : "Everything in this Google Drive"}
                  </span>
                  <span className="type-caption">
                    {scopeKind === "repos"
                      ? "READMEs, docs, issues, pull requests and releases from every repository the account owns, collaborates on or reaches through its organizations."
                      : "All supported files the connected account can open."}
                  </span>
                </span>
              </label>
              <label className={`src-option ${scopeMode === "selected" ? "is-selected" : ""}`}>
                <input type="radio" name="src-scope" value="selected" checked={scopeMode === "selected"} onChange={() => setScopeMode("selected")} />
                <span className="src-option__text">
                  <span className="type-body src-strong">Only the {scopeLabel} I choose</span>
                  <span className="type-caption">
                    {scopeKind === "repos"
                      ? "Index just the repositories you pick below. The list shows up to 1,000 of your most recently updated repositories; search to find one."
                      : "Index the folders you pick below, including their subfolders."}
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

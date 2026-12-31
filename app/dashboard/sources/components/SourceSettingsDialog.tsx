"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BrainCircuit, CalendarDays, Folder, GitBranch, Globe, Info, Lock, RefreshCw, Search, ShieldCheck, Sparkles } from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, Switch } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, type SelectOption } from "@/components/ui/select";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { SYNC_INTERVAL_OPTIONS, intervalLabel, schedulePickOf, type SchedulePick } from "@/lib/source-schedule";
import { connectorFor, type ScopeKind } from "./catalog";
import { GitHubWebhookPanel } from "./GitHubWebhookPanel";
import { TagInput } from "./ConnectorAdminPanel";
import type { PolicyData } from "./connect-model";
import { effectiveRule, hasExcludeRules, readExclude, visibilityAllowed, EMPTY_EXCLUDE, type EffectiveRule, type ExcludeRules } from "@/lib/connector-policy";
import { VISIBILITY, isLearningPaused, isSyncable, sourceAccount, sourceTypeLabel, visibilityOf, type Source, type Visibility } from "./source-utils";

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

interface SiteOption {
  id: string;
  name: string;
  followed: boolean;
}

interface CalendarOption {
  id: string;
  name: string;
  primary: boolean;
  accessRole: string | null;
}

type ScopeItem = { id: string; name: string; hint?: string; private?: boolean };

/** Wording and storage of each scope picker. `ids`/`names` are the Source.config keys saved through POST /config. */
const SCOPE: Record<
  ScopeKind,
  { tab: string; plural: string; allTitle: string; allDesc: string; someTitle: string; someDesc: string; empty: string; loadError: string; ids: string; names?: string }
> = {
  folders: {
    tab: "Folders",
    plural: "folders",
    allTitle: "Everything in this Google Drive",
    allDesc: "All supported files the connected account can open.",
    someTitle: "Only the folders I choose",
    someDesc: "Index the folders you pick below, including their subfolders.",
    empty: "This Google Drive has no folders.",
    loadError: "Couldn't load your Drive folders.",
    ids: "folderIds",
    names: "folderNames",
  },
  repos: {
    tab: "Repositories",
    plural: "repositories",
    allTitle: "Every repository this account can see",
    allDesc: "READMEs, docs, issues, pull requests and releases from every repository the account owns, collaborates on or reaches through its organizations.",
    someTitle: "Only the repositories I choose",
    someDesc: "Index just the repositories you pick below. The list shows up to 1,000 of your most recently updated repositories; search to find one.",
    empty: "This GitHub account has no repositories Noviant can see.",
    loadError: "Couldn't load your repositories.",
    ids: "selectedRepos",
  },
  sites: {
    tab: "SharePoint sites",
    plural: "sites",
    allTitle: "My OneDrive and the SharePoint sites I follow",
    allDesc: "Files in your OneDrive plus the document libraries of every SharePoint site you follow.",
    someTitle: "My OneDrive and the sites I choose",
    someDesc: "Your OneDrive plus the document libraries of the SharePoint sites you pick below, followed or not.",
    empty: "No SharePoint sites found for this account.",
    loadError: "Couldn't load your SharePoint sites.",
    ids: "siteIds",
    names: "siteNames",
  },
  calendars: {
    tab: "Calendars",
    plural: "calendars",
    allTitle: "Only my primary calendar",
    allDesc: "Events from the main calendar of the connected Google account.",
    someTitle: "The calendars I choose",
    someDesc: "Events from each calendar you pick below, such as shared team calendars. Each event stays visible only to its organizer and attendees.",
    empty: "This Google account has no other calendars.",
    loadError: "Couldn't load your calendars.",
    ids: "calendarIds",
    names: "calendarNames",
  },
};

const SCOPE_ICON: Record<ScopeKind, typeof Folder> = { folders: Folder, repos: GitBranch, sites: Globe, calendars: CalendarDays };
type Role = { id: string; name: string };

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
export type SettingsTab = "access" | "scope" | "rules" | "webhook";
type Tab = SettingsTab;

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
  setup = false,
  onClose,
  onSaved,
}: {
  /** The dialog is open while this is set. */
  sourceId: string | null;
  /** The source's row from GET /api/sources (visibility, sharedRoleIds, canManage…). */
  listed?: Source | null;
  initialTab: Tab;
  /**
   * Set up a source that was just connected: the first sync waits (lib/jobs/source-sync.ts
   * SETUP_WINDOW_MS) while the person chooses scope, visibility and what to skip, and the main
   * button starts it now.
   */
  setup?: boolean;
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
  const [exclude, setExclude] = useState<ExcludeRules>(EMPTY_EXCLUDE);
  const [initialExclude, setInitialExclude] = useState<ExcludeRules>(EMPTY_EXCLUDE);
  // The admin's connector policy for this source's tool: locked visibility, schedule limit, rules.
  const [policy, setPolicy] = useState<{ rule: EffectiveRule; admin: boolean } | null>(null);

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

  const loadItems = useCallback(async (id: string, kind: ScopeKind) => {
    setItemsLoading(true);
    setItemsError(null);
    try {
      if (kind === "folders") {
        const data = await apiFetch<{ folders?: DriveFolder[] }>(`/api/sources/${id}/folders`);
        setItems((data?.folders ?? []).map((f) => ({ id: f.id, name: f.name })));
      } else if (kind === "repos") {
        const repos = await apiFetch<Repo[]>(`/api/sources/${id}/github/repos`);
        setItems((repos ?? []).map((r) => ({ id: r.fullName, name: r.fullName, hint: r.private ? "Private" : undefined, private: r.private })));
      } else if (kind === "sites") {
        const data = await apiFetch<{ sites?: SiteOption[] }>(`/api/sources/${id}/sites`);
        setItems((data?.sites ?? []).map((site) => ({ id: site.id, name: site.name, hint: site.followed ? "Following" : undefined })));
      } else {
        const data = await apiFetch<{ calendars?: CalendarOption[] }>(`/api/sources/${id}/calendars`);
        setItems(
          (data?.calendars ?? []).map((c) => ({
            id: c.id,
            name: c.name,
            hint: c.primary ? "Primary" : c.accessRole === "reader" ? "View only" : undefined,
          }))
        );
      }
    } catch (err) {
      setItemsError(errorMessage(err, SCOPE[kind].loadError));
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
        if (kind === "folders" && !Array.isArray(config.folderIds) && typeof config.folderId === "string") {
          ids = [config.folderId];
        } else if (kind && Array.isArray(config[SCOPE[kind].ids])) {
          ids = (config[SCOPE[kind].ids] as unknown[]).filter((x): x is string => typeof x === "string");
        }
        const mode = ids.length > 0 ? "selected" : "all";
        setSource(s);
        setVisibility(vis);
        setRoleIds(shared);
        setScopeMode(mode);
        setSelected(ids);
        setInitial({ visibility: vis, roleIds: shared, scopeMode: mode, selected: ids });
        const ex = readExclude((config as Record<string, unknown>).exclude);
        setExclude(ex);
        setInitialExclude(ex);
        setPolicy(null);
        apiFetch<PolicyData>("/api/sources/policy")
          .then((p) => setPolicy({ rule: effectiveRule(p.policy, s.type), admin: p.canManage }))
          .catch(() => setPolicy(null));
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
  const firstSync =
    !!source && !!scopeKind && !!connectorFor(source.type)?.scopeBeforeFirstSync && !source.lastSyncedAt && source.status !== "syncing";
  const scopeChanged =
    !!initial &&
    !!scopeKind &&
    (firstSync ||
      scopeMode !== initial.scopeMode ||
      (scopeMode === "selected" &&
        (selected.length !== initial.selected.length || selected.some((id) => !initial.selected.includes(id)))));
  const scopeInvalid = !!scopeKind && scopeMode === "selected" && selected.length === 0;
  const excludeChanged = canManage && JSON.stringify(exclude) !== JSON.stringify(initialExclude);
  // Visibility the admin's lock allows for this person (admins aren't bound).
  const visibilityOk = (v: Visibility) =>
    !policy || visibilityAllowed(policy.rule, { roleId: null, permissions: policy.admin ? ["sources:manage"] : [] }, v, v === "roles" ? roleIds : []);
  const lockBlocks = canChangeAccess && accessChanged && !visibilityOk(visibility);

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
    if (excludeChanged) body.exclude = exclude;
    if (scopeChanged && scopeKind) {
      const { ids: idKey, names: nameKey } = SCOPE[scopeKind];
      const ids = scopeMode === "all" ? [] : selected;
      body[idKey] = ids;
      if (nameKey) {
        // Names are stored for display; keep saved names for items that did not load.
        const savedIds = Array.isArray(source.config?.[idKey]) ? (source.config![idKey] as string[]) : [];
        const savedNames = Array.isArray(source.config?.[nameKey]) ? (source.config![nameKey] as string[]) : [];
        body[nameKey] = ids.map((id) => items?.find((i) => i.id === id)?.name ?? savedNames[savedIds.indexOf(id)] ?? id);
      }
    }

    setSaving(true);
    let removed = 0;
    if (Object.keys(body).length > 0) {
      try {
        const res = await apiFetch<{ excludedRemoved?: number }>(`/api/sources/${source.id}/config`, { method: "POST", json: body });
        removed = res?.excludedRemoved ?? 0;
      } catch (err) {
        toast.error("Settings weren't saved", { description: errorMessage(err) });
        setSaving(false);
        return;
      }
    }

    let syncStarted = false;
    if (scopeChanged || setup) {
      try {
        await apiFetch(`/api/sources/${source.id}/sync`, { method: "POST" });
        syncStarted = true;
        toast.success(setup ? `${source.name} is syncing` : "Settings saved. A new sync has started.", setup ? { description: "Content appears on the Sources page as it's indexed." } : undefined);
      } catch (err) {
        toast.error("Settings saved, but the sync didn't start", {
          description: `${errorMessage(err)} Use Sync now to try again.`,
        });
      }
    } else if (accessChanged) {
      toast.success(`Visibility set to ${VISIBILITY[visibility].title}`, { description: VISIBILITY[visibility].description });
    } else {
      toast.success("Settings saved", removed ? { description: `${removed.toLocaleString()} matching ${removed === 1 ? "item was" : "items were"} removed.` } : undefined);
    }
    setSaving(false);
    onSaved(syncStarted);
    onClose();
  };

  const typeName = source ? sourceTypeLabel(source.type) : "";
  const scopeText = scopeKind ? SCOPE[scopeKind] : null;
  const scopeLabel = scopeText?.plural ?? "folders";
  const ScopeIcon = scopeKind ? SCOPE_ICON[scopeKind] : Folder;
  const paused = !!source && isLearningPaused(source);

  // Learning is switched on its own (saved at once), apart from the Save button.
  const [learningSaving, setLearningSaving] = useState(false);
  const setLearning = async (on: boolean) => {
    if (!source) return;
    setLearningSaving(true);
    try {
      await apiFetch(`/api/sources/${source.id}/config`, { method: "POST", json: { memoryExtraction: on ? "on" : "off" } });
      const config = { ...(source.config ?? {}) };
      if (on) delete config.memoryExtraction;
      else config.memoryExtraction = "off";
      setSource({ ...source, config });
      toast.success(on ? `Noviant learns from ${source.name} again` : `Learning paused for ${source.name}`, {
        description: on
          ? "New and changed content can add memories again. Nothing from the pause is learned after the fact unless it changes."
          : "Search and answers still use this source. Memories already learned stay until you forget them in Memory.",
      });
      onSaved(false);
    } catch (err) {
      toast.error("Couldn't change learning for this source", { description: errorMessage(err) });
    } finally {
      setLearningSaving(false);
    }
  };

  // The sync schedule is also saved at once, like learning.
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const schedulePick: SchedulePick = source ? schedulePickOf(source) : "60";
  const scheduleOptions = useMemo(() => {
    const opts: SelectOption[] = [
      { value: "off", label: "Off", description: "Only Sync now and live updates" },
      ...SYNC_INTERVAL_OPTIONS.filter((o) => !policy?.rule.minIntervalMinutes || policy.admin || o.minutes >= policy.rule.minIntervalMinutes).map((o) => ({
        value: `${o.minutes}`,
        label: o.label,
      })),
    ];
    // A connector may have set an interval the picker doesn't list (Salesforce, WhatsApp).
    if (schedulePick !== "off" && !opts.some((o) => o.value === schedulePick)) {
      opts.splice(1, 0, { value: schedulePick, label: intervalLabel(Number(schedulePick)) });
    }
    return opts;
  }, [schedulePick, policy]);
  const setSchedule = async (pick: string) => {
    if (!source || pick === schedulePick) return;
    const enabled = pick !== "off";
    const intervalMinutes = enabled ? Number(pick) : source.syncIntervalMinutes || 60;
    setScheduleSaving(true);
    try {
      const saved = await apiFetch<{ scheduleEnabled: boolean; syncIntervalMinutes: number; nextSyncAt: string | null }>(
        `/api/sources/${source.id}/config`,
        // "Off" keeps the current interval for when the schedule is turned back on.
        { method: "POST", json: { schedule: { enabled, intervalMinutes } } }
      );
      setSource({ ...source, scheduleEnabled: saved.scheduleEnabled, syncIntervalMinutes: saved.syncIntervalMinutes, nextSyncAt: saved.nextSyncAt });
      toast.success(enabled ? `${source.name} syncs ${intervalLabel(intervalMinutes).toLowerCase()}` : `Scheduled syncs off for ${source.name}`, {
        description: enabled
          ? "Live updates from the tool still arrive in between."
          : "Use Sync now to refresh it. Live updates from the tool still arrive.",
      });
      onSaved(false);
    } catch (err) {
      toast.error("Couldn't change the sync schedule", { description: errorMessage(err) });
    } finally {
      setScheduleSaving(false);
    }
  };
  const nextSync = source?.nextSyncAt ? new Date(source.nextSyncAt) : null;
  const scheduleCaption =
    schedulePick === "off"
      ? "Off: Noviant syncs this source only when you press Sync now or the tool sends a change."
      : source?.status === "syncing"
        ? "Syncing now."
        : !nextSync || nextSync.getTime() <= Date.now()
          ? "The next sync is due now."
          : `Next sync in ${formatDistanceToNowStrict(nextSync)}.`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={source ? (setup ? `Set up ${source.name}` : `${source.name} settings`) : "Source settings"}
      description={
        source && setup
          ? "Choose what Noviant indexes, who sees it and what to skip. The first sync starts when you press Start sync, or by itself in a few minutes."
          : source
          ? `Choose who can see this ${typeName} source${scopeKind ? `, which ${scopeLabel} Noviant indexes` : ""}${canManage && isSyncable(source.type) ? `${scopeKind ? "," : ""} and how often it syncs` : ""}.`
          : undefined
      }
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>
            {setup ? "Later" : "Cancel"}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            onClick={save}
            disabled={!source || saving || (!setup && !accessChanged && !scopeChanged && !excludeChanged) || scopeInvalid || accessInvalid || lockBlocks}
            aria-busy={saving}
          >
            {saving ? "Saving…" : setup ? "Start sync" : scopeChanged ? "Save and sync" : "Save changes"}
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
            {paused && (
              <span className="ui-badge ui-badge--warning" title="Noviant doesn't learn memories from this source. Search and answers still use it.">
                Learning paused
              </span>
            )}
          </div>

          {setup && (
            <div className="src-note asx-setup-note">
              <Sparkles aria-hidden="true" />
              <p>
                Connected. Nothing has been read yet: pick what to index and who sees it, then start the first sync.
                {policy?.rule.configured ? " Your admin's settings for this tool are already applied." : ""}
              </p>
            </div>
          )}

          {(scopeKind || (canManage && isSyncable(source.type))) && (
            <SegmentedControl
              label="Settings section"
              className="src-seg-start"
              value={tab}
              onChange={setTab}
              segments={[
                { value: "access", label: "Who can see it" },
                ...(scopeKind ? [{ value: "scope" as const, label: SCOPE[scopeKind].tab }] : []),
                ...(canManage && isSyncable(source.type) ? [{ value: "rules" as const, label: "What to skip" }] : []),
                ...(source.type === "github" ? [{ value: "webhook" as const, label: "Live updates" }] : []),
              ]}
            />
          )}

          {tab === "rules" && canManage && (
            <fieldset className="src-option-list">
              <legend className="type-heading src-legend-title">What Noviant never indexes</legend>
              <p className="type-caption">
                Items that match are left out of search and answers. Matching items already indexed are removed when you save.
              </p>
              {policy && hasExcludeRules(policy.rule.exclude) && (
                <div className="asx-admin-rules">
                  <span className="asx-field__label">
                    <Lock size={12} aria-hidden="true" /> Set by your admin for every {typeName} source
                  </span>
                  <div className="asx-actions">
                    {policy.rule.exclude.keywords.map((k) => <span key={`k${k}`} className="asx-pill">Title: {k}</span>)}
                    {policy.rule.exclude.locations.map((k) => <span key={`l${k}`} className="asx-pill">In: {k}</span>)}
                    {policy.rule.exclude.fileTypes.map((k) => <span key={`f${k}`} className="asx-pill">.{k}</span>)}
                    {policy.rule.exclude.olderThanMonths ? <span className="asx-pill">Older than {policy.rule.exclude.olderThanMonths} months</span> : null}
                  </div>
                </div>
              )}
              <div className="asx-rules">
                <TagInput id="src-ex-kw" label="Titles containing" values={exclude.keywords} onChange={(v) => setExclude({ ...exclude, keywords: v })} placeholder="salary, confidential" />
                <TagInput id="src-ex-loc" label="Channels, folders or projects named" values={exclude.locations} onChange={(v) => setExclude({ ...exclude, locations: v })} placeholder="#random, Archive" />
                <TagInput
                  id="src-ex-ft"
                  label="File types"
                  values={exclude.fileTypes}
                  onChange={(v) => setExclude({ ...exclude, fileTypes: v.map((t) => t.replace(/^\./, "").toLowerCase()) })}
                  placeholder="xlsx, csv"
                />
                <div className="asx-tags">
                  <span className="asx-field__label">Last changed</span>
                  <Select
                    aria-label="Skip items older than"
                    size="sm"
                    value={exclude.olderThanMonths ? String(exclude.olderThanMonths) : "none"}
                    onChange={(v) => setExclude({ ...exclude, olderThanMonths: v === "none" ? null : Number(v) })}
                    options={[
                      { value: "none", label: "Any age" },
                      { value: "3", label: "Older than 3 months" },
                      { value: "6", label: "Older than 6 months" },
                      { value: "12", label: "Older than a year" },
                      { value: "24", label: "Older than 2 years" },
                    ]}
                    menuWidth={220}
                    className="asx-select"
                  />
                </div>
              </div>
            </fieldset>
          )}

          {tab === "access" && (
            <fieldset className="src-option-list" disabled={!canChangeAccess}>
              <legend className="type-heading src-legend-title">Who can see this source</legend>
              <p className="type-caption">
                Controls who gets answers from this source in Ask Noviant and search.
                {source.ownerName && !source.isOwner ? ` Connected by ${source.ownerName}.` : ""}
              </p>
              {!canChangeAccess && (
                <p className="type-caption">
                  Only the person who connected it, or an admin who can manage sources, can change this.
                </p>
              )}
              {policy?.rule.lockVisibility && !policy.admin && (
                <p className="type-caption">
                  <Lock size={12} aria-hidden="true" /> Your admin limits who can see {typeName} sources, so wider options are turned off.
                </p>
              )}
              {(["everyone", "roles", "private"] as Visibility[]).map((v) => (
                <label key={v} className={`src-option ${visibility === v ? "is-selected" : ""}`} data-disabled={(v !== "roles" && !visibilityOk(v)) || undefined}>
                  <input
                    type="radio"
                    name="src-visibility"
                    value={v}
                    checked={visibility === v}
                    disabled={v !== "roles" && !visibilityOk(v)}
                    onChange={() => setVisibility(v)}
                  />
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

              {lockBlocks && (
                <p className="type-caption" role="alert">
                  Your admin limits who can see {typeName} sources. Choose the same roles or fewer.
                </p>
              )}
              <div className="src-note">
                <Info aria-hidden="true" />
                <p>
                  This applies to the whole source. Inside it, items that {typeName} reports as shared with specific people are only
                  shown to those people, matched by their email or a connected account (Profile → Connected accounts). Manage
                  documents shows each item&apos;s access.
                  {scopeKind ? ` Use the ${SCOPE[scopeKind].tab} tab to choose what Noviant indexes.` : ""}
                </p>
              </div>
            </fieldset>
          )}

          {tab === "access" && canManage && (
            <section className="src-learning" aria-labelledby="src-learning-title">
              <div className="src-learning__row">
                <span className={`ui-icon-well ui-icon-well--sm ${paused ? "ui-icon-well--muted" : "ui-icon-well--accent"}`} aria-hidden="true">
                  <BrainCircuit />
                </span>
                <span className="src-learning__text">
                  <label id="src-learning-title" htmlFor="src-learning-switch" className="type-body src-strong">
                    Learn from this source
                  </label>
                  <span className="type-caption">
                    {paused
                      ? "Paused: Noviant doesn't add memories from new or changed content here. Search and answers still use it."
                      : "Noviant adds decisions, facts and owners it finds here to the workspace memory, following this source's access."}
                  </span>
                </span>
                <Switch id="src-learning-switch" checked={!paused} disabled={learningSaving} onCheckedChange={(on) => void setLearning(on)} />
              </div>
            </section>
          )}

          {tab === "access" && canManage && isSyncable(source.type) && (
            <section className="src-learning src-schedule" aria-labelledby="src-schedule-title">
              <div className="src-learning__row">
                <span
                  className={`ui-icon-well ui-icon-well--sm ${schedulePick === "off" ? "ui-icon-well--muted" : "ui-icon-well--accent"}`}
                  aria-hidden="true"
                >
                  <RefreshCw />
                </span>
                <span className="src-learning__text">
                  <span id="src-schedule-title" className="type-body src-strong">
                    Sync schedule
                  </span>
                  <span className="type-caption">{scheduleCaption}</span>
                </span>
                <Select
                  aria-label="Sync schedule"
                  className="src-schedule__select"
                  size="sm"
                  value={schedulePick}
                  onChange={(v) => void setSchedule(v)}
                  options={scheduleOptions}
                  disabled={scheduleSaving}
                  menuWidth={240}
                />
              </div>
            </section>
          )}

          {tab === "webhook" && canManage && source.type === "github" && <GitHubWebhookPanel sourceId={source.id} />}

          {tab === "scope" && scopeKind && scopeText && (
            <fieldset className="src-option-list">
              <legend className="type-heading src-legend-title">What Noviant indexes</legend>
              {firstSync && (
                <p className="type-caption">This source hasn&apos;t synced yet. Choose what to index, then save to start the first sync.</p>
              )}
              <label className={`src-option ${scopeMode === "all" ? "is-selected" : ""}`}>
                <input type="radio" name="src-scope" value="all" checked={scopeMode === "all"} onChange={() => setScopeMode("all")} />
                <span className="src-option__text">
                  <span className="type-body src-strong">{scopeText.allTitle}</span>
                  <span className="type-caption">{scopeText.allDesc}</span>
                </span>
              </label>
              <label className={`src-option ${scopeMode === "selected" ? "is-selected" : ""}`}>
                <input type="radio" name="src-scope" value="selected" checked={scopeMode === "selected"} onChange={() => setScopeMode("selected")} />
                <span className="src-option__text">
                  <span className="type-body src-strong">{scopeText.someTitle}</span>
                  <span className="type-caption">{scopeText.someDesc}</span>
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
                            {query.trim() ? `No ${scopeLabel} match “${query}”.` : scopeText.empty}
                          </p>
                        ) : (
                          filteredItems.map((item) => {
                            const on = selected.includes(item.id);
                            return (
                              <label key={item.id} className={`src-picker__row ${on ? "is-selected" : ""}`}>
                                <span className="src-picker__name">
                                  <ScopeIcon size={16} aria-hidden="true" />
                                  <span>{item.name}</span>
                                  {item.hint && (
                                    <span className="src-picker__hint">
                                      {item.private && <Lock size={12} aria-hidden="true" />} {item.hint}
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
                        {scopeKind === "repos" && items.length >= 1000 ? " Showing your 1,000 most recently updated repositories. Search to find others." : ""}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className="src-note">
                <Info aria-hidden="true" />
                <p>
                  {scopeKind === "sites" || scopeKind === "calendars"
                    ? `Saving a new choice starts a full sync. Documents from ${scopeLabel} you leave out are removed from Noviant.`
                    : `Saving a new scope starts a sync. Documents already indexed from ${scopeLabel} you leave out stay in Noviant until you delete them in Manage documents.`}
                </p>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </Dialog>
  );
}

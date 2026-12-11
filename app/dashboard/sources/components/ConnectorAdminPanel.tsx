"use client";

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Activity, Clock, Filter, RotateCcw, ShieldCheck, Users, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, type SelectOption } from "@/components/ui/select";
import { apiFetch, errorMessage } from "@/lib/client-api";
import {
  ACTION_MODE_TEXT,
  AVAILABILITY_TEXT,
  EMPTY_EXCLUDE,
  type ConnectorActionMode,
  type ConnectorAvailability,
  type ConnectorPolicy,
  type ConnectorRule,
  type ExcludeRules,
} from "@/lib/connector-policy";
import { SYNC_INTERVAL_OPTIONS } from "@/lib/source-schedule";
import type { SourceVisibility } from "@/lib/source-visibility";
import { formatRelative } from "./source-utils";
import type { ConnectorHealth } from "./connect-model";

type Draft = {
  availability: ConnectorAvailability;
  connectRoleIds: string[];
  connectTeamIds: string[];
  defaultVisibility: SourceVisibility | "tool";
  defaultRoleIds: string[];
  lockVisibility: boolean;
  defaultInterval: string;
  minInterval: string;
  exclude: ExcludeRules;
  actions: ConnectorActionMode;
};

function draftOf(policy: ConnectorPolicy, type: string): Draft {
  const r: ConnectorRule = policy.connectors[type] ?? {};
  return {
    availability: r.availability ?? policy.defaultAvailability,
    connectRoleIds: r.connectRoleIds ?? [],
    connectTeamIds: r.connectTeamIds ?? [],
    defaultVisibility: r.defaultVisibility ?? "tool",
    defaultRoleIds: r.defaultRoleIds ?? [],
    lockVisibility: r.lockVisibility ?? false,
    defaultInterval: r.defaultIntervalMinutes ? String(r.defaultIntervalMinutes) : "tool",
    minInterval: r.minIntervalMinutes ? String(r.minIntervalMinutes) : "none",
    exclude: r.exclude ?? EMPTY_EXCLUDE,
    actions: r.actions ?? "allowed",
  };
}

const INTERVALS: SelectOption[] = SYNC_INTERVAL_OPTIONS.map((o) => ({ value: String(o.minutes), label: o.label }));
const AGE_OPTIONS: SelectOption[] = [
  { value: "none", label: "Any age" },
  { value: "3", label: "Older than 3 months" },
  { value: "6", label: "Older than 6 months" },
  { value: "12", label: "Older than a year" },
  { value: "24", label: "Older than 2 years" },
  { value: "36", label: "Older than 3 years" },
];

/** A row of removable chips with an input that adds one on Enter or comma. */
export function TagInput({ label, values, onChange, placeholder, id }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string; id: string }) {
  const [text, setText] = useState("");
  const add = () => {
    const parts = text.split(",").map((t) => t.trim()).filter(Boolean);
    if (!parts.length) return;
    onChange([...new Set([...values, ...parts])].slice(0, 50));
    setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !text && values.length) {
      onChange(values.slice(0, -1));
    }
  };
  return (
    <div className="asx-tags">
      <label htmlFor={id} className="asx-field__label">{label}</label>
      <div className="asx-tags__box">
        {values.map((v) => (
          <span key={v} className="asx-tag">
            {v}
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onBlur={add}
          placeholder={values.length ? "" : placeholder}
          className="asx-tags__input"
        />
      </div>
    </div>
  );
}

function RoleChips({ roles, value, onChange, label }: { roles: { id: string; name: string }[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <div className="asx-chips" role="group" aria-label={label}>
      {roles.map((r) => {
        const on = value.includes(r.id);
        return (
          <button
            key={r.id}
            type="button"
            className="asx-chip"
            data-active={on || undefined}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== r.id) : [...value, r.id])}
          >
            {r.name}
          </button>
        );
      })}
    </div>
  );
}

/** The "Who can connect" hint: roles and teams narrow it, and belonging to either is enough. */
export function whoCanConnectHint(roles: number, teams: number): string {
  if (!roles && !teams) return "Anyone who can connect sources. Pick roles or teams to narrow it.";
  if (roles && teams) return "People with these roles or on these teams (and admins).";
  return roles ? "Only these roles (and admins)." : "Only people on these teams (and admins).";
}

/**
 * Admin settings for one connector in "Add a source": availability, who can connect, default
 * visibility (and its lock), schedule limits, exclusion rules and what automations may do. Saved
 * through PUT /api/sources/policy; the server enforces every one of them.
 */
export function ConnectorAdminPanel({
  type,
  name,
  policy,
  roles,
  teams = [],
  health,
  hasActions,
  onSaved,
}: {
  type: string;
  name: string;
  policy: ConnectorPolicy;
  roles: { id: string; name: string }[];
  teams?: { id: string; name: string }[];
  health: ConnectorHealth | null;
  hasActions: boolean;
  onSaved: (policy: ConnectorPolicy) => void;
}) {
  const initial = useMemo(() => draftOf(policy, type), [policy, type]);
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(initial), [initial]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const customised = !!policy.connectors[type];
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setEx = <K extends keyof ExcludeRules>(k: K, v: ExcludeRules[K]) => setDraft((d) => ({ ...d, exclude: { ...d.exclude, [k]: v } }));

  const invalid =
    (draft.defaultVisibility === "roles" && draft.defaultRoleIds.length === 0) ||
    (draft.defaultInterval !== "tool" && draft.minInterval !== "none" && Number(draft.defaultInterval) < Number(draft.minInterval));

  const save = async (reset = false) => {
    setSaving(true);
    try {
      const rule = reset
        ? null
        : {
            availability: draft.availability,
            connectRoleIds: draft.availability === "on" ? draft.connectRoleIds : [],
            connectTeamIds: draft.availability === "on" ? draft.connectTeamIds : [],
            defaultVisibility: draft.defaultVisibility === "tool" ? null : draft.defaultVisibility,
            defaultRoleIds: draft.defaultVisibility === "roles" ? draft.defaultRoleIds : [],
            lockVisibility: draft.defaultVisibility !== "tool" && draft.lockVisibility,
            defaultIntervalMinutes: draft.defaultInterval === "tool" ? null : Number(draft.defaultInterval),
            minIntervalMinutes: draft.minInterval === "none" ? null : Number(draft.minInterval),
            exclude: draft.exclude,
            actions: draft.actions,
          };
      const res = await apiFetch<{ policy: ConnectorPolicy; slowed: number; removed: number }>("/api/sources/policy", {
        method: "PUT",
        json: { type, rule },
      });
      onSaved(res.policy);
      const extra = [
        res.removed ? `${res.removed.toLocaleString()} matching ${res.removed === 1 ? "item was" : "items were"} removed.` : "",
        res.slowed ? `${res.slowed} ${res.slowed === 1 ? "source was" : "sources were"} slowed to the new limit.` : "",
      ].filter(Boolean).join(" ");
      toast.success(reset ? `${name} is back to the workspace defaults` : `${name} settings saved`, extra ? { description: extra } : undefined);
    } catch (err) {
      toast.error(`Couldn't save ${name} settings`, { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const visOptions: SelectOption[] = [
    { value: "tool", label: "Follow the tool", description: "The tool's own sharing decides" },
    { value: "everyone", label: "Everyone in the workspace" },
    { value: "roles", label: "Chosen roles" },
    { value: "private", label: "Only the person who connects it" },
  ];

  return (
    <section className="asx-admin" aria-labelledby={`asx-admin-${type}`}>
      <div className="asx-admin__head">
        <h3 id={`asx-admin-${type}`} className="asx-admin__title">
          <ShieldCheck size={16} aria-hidden="true" /> Admin settings
        </h3>
        {health && health.sources > 0 ? (
          <span className="asx-admin__health">
            <Activity size={14} aria-hidden="true" />
            {health.sources} {health.sources === 1 ? "source" : "sources"} · {health.items.toLocaleString()} items
            {health.errors ? <span className="asx-admin__err"> · {health.errors} failing</span> : null}
            {health.lastSyncedAt ? ` · synced ${formatRelative(health.lastSyncedAt)}` : ""}
            {health.owners.length ? ` · ${health.owners.slice(0, 3).join(", ")}${health.owners.length > 3 ? ` +${health.owners.length - 3}` : ""}` : ""}
          </span>
        ) : (
          <span className="asx-admin__health">Not connected in this workspace yet</span>
        )}
      </div>

      <div className="asx-admin__rows">
        <div className="asx-row">
          <div className="asx-row__label">
            <span className="asx-row__title">Availability</span>
            <span className="asx-row__hint">{AVAILABILITY_TEXT[draft.availability].description}</span>
          </div>
          <SegmentedControl
            label={`${name} availability`}
            size="sm"
            value={draft.availability}
            onChange={(v) => set("availability", v)}
            segments={(["on", "admins", "off"] as ConnectorAvailability[]).map((v) => ({ value: v, label: AVAILABILITY_TEXT[v].label }))}
          />
        </div>

        {draft.availability === "on" && (roles.length > 0 || teams.length > 0) && (
          <div className="asx-row asx-row--stack">
            <div className="asx-row__label">
              <span className="asx-row__title"><Users size={14} aria-hidden="true" /> Who can connect</span>
              <span className="asx-row__hint">{whoCanConnectHint(draft.connectRoleIds.length, draft.connectTeamIds.length)}</span>
            </div>
            {roles.length > 0 && (
              <div className="asx-tags">
                <span className="asx-field__label">Roles</span>
                <RoleChips roles={roles} value={draft.connectRoleIds} onChange={(v) => set("connectRoleIds", v)} label={`Roles that can connect ${name}`} />
              </div>
            )}
            {teams.length > 0 && (
              <div className="asx-tags">
                <span className="asx-field__label">Teams</span>
                <RoleChips roles={teams} value={draft.connectTeamIds} onChange={(v) => set("connectTeamIds", v)} label={`Teams that can connect ${name}`} />
              </div>
            )}
          </div>
        )}

        <div className="asx-row asx-row--stack">
          <div className="asx-row__split">
            <div className="asx-row__label">
              <span className="asx-row__title">Who sees new sources</span>
              <span className="asx-row__hint">Applied when someone connects {name}.</span>
            </div>
            <Select
              aria-label={`Default visibility for ${name}`}
              size="sm"
              value={draft.defaultVisibility}
              onChange={(v) => set("defaultVisibility", v as Draft["defaultVisibility"])}
              options={visOptions}
              menuWidth={260}
              className="asx-select"
            />
          </div>
          {draft.defaultVisibility === "roles" && (
            <RoleChips roles={roles} value={draft.defaultRoleIds} onChange={(v) => set("defaultRoleIds", v)} label={`Roles that see ${name} by default`} />
          )}
          {draft.defaultVisibility !== "tool" && (
            <label className="asx-lock">
              <Switch checked={draft.lockVisibility} onCheckedChange={(v) => set("lockVisibility", v)} label="Lock visibility" />
              <span>Lock it: members can&apos;t share these sources with more people</span>
            </label>
          )}
        </div>

        <div className="asx-row">
          <div className="asx-row__label">
            <span className="asx-row__title"><Clock size={14} aria-hidden="true" /> Sync schedule</span>
            <span className="asx-row__hint">Default for new sources, and the fastest anyone may choose.</span>
          </div>
          <div className="asx-row__controls">
            <Select
              aria-label="Default schedule"
              size="sm"
              value={draft.defaultInterval}
              onChange={(v) => set("defaultInterval", v)}
              options={[{ value: "tool", label: "Every hour (default)" }, ...INTERVALS]}
              menuWidth={220}
              className="asx-select"
            />
            <Select
              aria-label="Fastest allowed"
              size="sm"
              value={draft.minInterval}
              onChange={(v) => set("minInterval", v)}
              options={[{ value: "none", label: "No limit" }, ...INTERVALS.map((o) => ({ ...o, label: `At most ${String(o.label).toLowerCase()}` }))]}
              menuWidth={240}
              className="asx-select"
            />
          </div>
        </div>

        <div className="asx-row asx-row--stack">
          <div className="asx-row__label">
            <span className="asx-row__title"><Filter size={14} aria-hidden="true" /> Never index</span>
            <span className="asx-row__hint">Applies to every {name} source. Matching items already indexed are removed when you save.</span>
          </div>
          <div className="asx-rules">
            <TagInput id={`asx-kw-${type}`} label="Titles containing" values={draft.exclude.keywords} onChange={(v) => setEx("keywords", v)} placeholder="salary, confidential, offer letter" />
            <TagInput id={`asx-loc-${type}`} label="Channels, folders or projects named" values={draft.exclude.locations} onChange={(v) => setEx("locations", v)} placeholder="#exec, HR, Legal" />
            <TagInput id={`asx-ft-${type}`} label="File types" values={draft.exclude.fileTypes} onChange={(v) => setEx("fileTypes", v.map((t) => t.replace(/^\./, "").toLowerCase()))} placeholder="xlsx, csv" />
            <div className="asx-tags">
              <span className="asx-field__label">Last changed</span>
              <Select
                aria-label="Skip items older than"
                size="sm"
                value={draft.exclude.olderThanMonths ? String(draft.exclude.olderThanMonths) : "none"}
                onChange={(v) => setEx("olderThanMonths", v === "none" ? null : Number(v))}
                options={AGE_OPTIONS}
                menuWidth={220}
                className="asx-select"
              />
            </div>
          </div>
        </div>

        {hasActions && (
          <div className="asx-row">
            <div className="asx-row__label">
              <span className="asx-row__title"><Zap size={14} aria-hidden="true" /> Automations</span>
              <span className="asx-row__hint">{ACTION_MODE_TEXT[draft.actions].description}</span>
            </div>
            <SegmentedControl
              label={`What automations may do in ${name}`}
              size="sm"
              value={draft.actions}
              onChange={(v) => set("actions", v)}
              segments={(["allowed", "approval", "read_only"] as ConnectorActionMode[]).map((v) => ({ value: v, label: ACTION_MODE_TEXT[v].label }))}
            />
          </div>
        )}
      </div>

      <div className="asx-admin__foot">
        {customised && (
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void save(true)} disabled={saving}>
            <RotateCcw aria-hidden="true" /> Reset to defaults
          </button>
        )}
        <span className="asx-admin__note">Changes are logged in the audit log.</span>
        <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => void save()} disabled={!dirty || saving || invalid} aria-busy={saving}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </div>
    </section>
  );
}


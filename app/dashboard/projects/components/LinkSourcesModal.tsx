"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Loader2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SourceLogo } from "@/components/ui/source-logo";
import { SOURCE_LABEL, type ProjectLink } from "../types";

type Source = { id: string; name: string; type: string; status: string; itemsIndexed?: number };
type Scope = { type: string; id: string; name: string; documents: number };

const SCOPE_LABEL: Record<string, string> = {
  source: "Whole source",
  channel: "Channel",
  page: "Page and sub-pages",
  folder: "Folder",
  repo: "Repository",
  linear_team: "Team",
  linear_project: "Project",
  asana_project: "Project",
  jira_project: "Project",
  confluence_space: "Space",
};

type Props = {
  open: boolean;
  projectId: string;
  existing: ProjectLink[];
  onClose: () => void;
  onLinked: (message: string) => void;
};

export default function LinkSourcesModal({ open, projectId, existing, onClose, onLinked }: Props) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [scopes, setScopes] = useState<Scope[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSources = useCallback(async () => {
    setSources(null);
    setSourcesError(null);
    try {
      const d = await apiFetch<{ sources?: Source[] }>("/api/sources");
      setSources(d.sources ?? []);
    } catch (err) {
      setSourcesError(errorMessage(err, "Couldn't load your connected sources."));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSource(null); setScopes(null); setSelected(new Set()); setQuery(""); setError(null);
    loadSources();
  }, [open, loadSources]);

  const pickSource = async (s: Source) => {
    setSource(s); setScopes(null); setSelected(new Set()); setQuery(""); setError(null);
    try {
      const data = await apiFetch<{ scopes: Scope[] }>(`/api/sources/${s.id}/scopes`);
      setScopes(data.scopes);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load what's in this source."));
      setScopes([]);
    }
  };

  const linkedKeys = useMemo(
    () => new Set(existing.filter(l => l.sourceId === source?.id).map(l => `${l.scopeType}:${l.scopeId}`)),
    [existing, source]
  );

  const visibleScopes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (scopes ?? []).filter(s => !q || s.name.toLowerCase().includes(q));
  }, [scopes, query]);

  const keyOf = (s: Scope) => `${s.type}:${s.id}`;
  const toggle = (s: Scope) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(keyOf(s))) next.delete(keyOf(s)); else next.add(keyOf(s));
      return next;
    });

  const save = async () => {
    if (!source || !scopes) return;
    setSaving(true); setError(null);
    try {
      const picked = scopes.filter(s => selected.has(keyOf(s))).map(s => ({ type: s.type, id: s.id, name: s.name }));
      const data = await apiFetch<{ tags: { linked: number } }>(`/api/projects/${projectId}/links`, {
        method: "POST",
        json: { sourceId: source.id, scopes: picked },
      });
      const t = data.tags;
      onLinked(`Linked ${picked.length} item${picked.length === 1 ? "" : "s"}. ${t.linked} document${t.linked === 1 ? "" : "s"} now belong to this project.`);
    } catch (err) {
      setError(errorMessage(err, "Couldn't link these items. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={source ? `Link from ${source.name}` : "Link sources"}
      description={source ? "Pick what belongs to this project. Everything inside it joins the project's memory." : "Choose a connected source."}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="ui-btn ui-btn--primary" disabled={!source || selected.size === 0 || saving} onClick={save}>
            {saving && <Loader2 className="animate-spin" />}
            {selected.size > 0 ? `Link ${selected.size} ${selected.size === 1 ? "item" : "items"}` : "Link items"}
          </button>
        </>
      }
    >
        <div className="pj-form-body">
          {error && <div className="pj-error" role="alert">{error}</div>}

          {!source && (
            sourcesError ? (
              <ErrorState compact title="Couldn't load sources" message={sourcesError} onRetry={loadSources} />
            ) : sources === null ? (
              <div className="pj-stack">{[0, 1, 2].map(i => <div key={i} className="ui-skeleton pj-skel-pick" />)}</div>
            ) : sources.length === 0 ? (
              <EmptyState compact title="No sources connected" description="Connect Slack, Notion, Drive or another tool on the Sources page first." />
            ) : (
              <div className="ui-card pj-list">
                {sources.map(s => (
                  <button key={s.id} type="button" className="pj-list-row pj-pick" onClick={() => pickSource(s)}>
                    <span className="pj-ident">
                      <SourceLogo type={s.type} />
                      <span>
                        <span className="pj-name">{s.name}</span>
                        <span className="pj-sub">{SOURCE_LABEL[s.type] ?? s.type}</span>
                      </span>
                    </span>
                    <ChevronRight size={16} className="pj-pick-chevron" aria-hidden="true" />
                  </button>
                ))}
              </div>
            )
          )}

          {source && (
            <>
              <FilterToolbar
                leading={
                  <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => { setSource(null); setScopes(null); }}>
                    <ArrowLeft /> All sources
                  </button>
                }
                search={{ value: query, onChange: setQuery, placeholder: "Search items" }}
              />

              {scopes === null ? (
                <div className="pj-stack">{[0, 1, 2, 3].map(i => <div key={i} className="ui-skeleton pj-skel-scope" />)}</div>
              ) : visibleScopes.length === 0 ? (
                <EmptyState compact title="Nothing to link yet" description="Sync this source first. Channels, folders and repos show up here once their documents are indexed." />
              ) : (
                <div className="ui-card pj-list" role="listbox" aria-multiselectable="true" aria-label="Items to link">
                  {visibleScopes.map(s => {
                    const linked = linkedKeys.has(keyOf(s));
                    const on = selected.has(keyOf(s));
                    return (
                      <button
                        key={keyOf(s)}
                        type="button"
                        role="option"
                        aria-selected={on || linked}
                        disabled={linked}
                        className="pj-list-row pj-pick"
                        data-on={on ? "true" : "false"}
                        onClick={() => toggle(s)}
                      >
                        <span className="pj-ident">
                          <span className="pj-check" aria-hidden="true">{(on || linked) && <Check size={12} />}</span>
                          <span>
                            <span className="pj-name">{s.name}</span>
                            <span className="pj-sub">{SCOPE_LABEL[s.type] ?? s.type} · {s.documents.toLocaleString()} document{s.documents === 1 ? "" : "s"}</span>
                          </span>
                        </span>
                        {linked && <span className="ui-badge ui-badge--neutral">Linked</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
    </Dialog>
  );
}

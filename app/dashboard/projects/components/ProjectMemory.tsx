"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import {
  AlertTriangle, Brain, CheckCircle2, ExternalLink, Flag, Handshake, HelpCircle, Info, Loader2, Plus, RefreshCw, Sparkles, Trash2, X,
} from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { SourceLogo } from "@/components/ui/source-logo";
import { SOURCE_LABEL } from "../types";
import { useIsCompact } from "@/lib/mobile";
import { ChipRow } from "@/app/dashboard/components/mobile/ActionSheet";
import { UrlParamSync, initialUrlParam } from "@/app/dashboard/components/UrlParamSync";

type MemoryType = "decision" | "risk" | "commitment" | "milestone" | "question" | "fact";
type Memory = {
  id: string;
  type: MemoryType;
  title: string;
  content: string;
  occurredAt: string;
  confidence: number | null;
  manual: boolean;
  freshness: { score: number; label: "Fresh" | "Aged" | "Stale" };
  source: { documentId: string | null; title: string | null; url: string | null; type: string; name: string };
};

export const MEMORY_META: Record<MemoryType, { label: string; plural: string; icon: typeof Flag }> = {
  decision: { label: "Decision", plural: "Decisions", icon: CheckCircle2 },
  risk: { label: "Risk", plural: "Risks", icon: AlertTriangle },
  milestone: { label: "Milestone", plural: "Milestones", icon: Flag },
  question: { label: "Open question", plural: "Questions", icon: HelpCircle },
  fact: { label: "Fact", plural: "Facts", icon: Info },
  commitment: { label: "Commitment", plural: "Commitments", icon: Handshake },
};

const FRESH_TONE = { Fresh: "success", Aged: "warning", Stale: "error" } as const;

type MemoryPage = { items: Memory[]; counts: Record<string, number>; pendingDocuments: number };
type ExtractResult = { processed: number; created: number; remaining: number };

type Props = { projectId: string; canManage: boolean; onChanged: () => void };

const TYPE_VALUES: ("all" | MemoryType)[] = ["all", ...(Object.keys(MEMORY_META) as MemoryType[])];

export default function ProjectMemory({ projectId, canManage, onChanged }: Props) {
  // ?type=decision (the "Decisions recorded" tile) opens that type. Mounts in the browser only.
  const [type, setType] = useState<"all" | MemoryType>(() => initialUrlParam("type", TYPE_VALUES, "all"));
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Memory[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [pending, setPending] = useState(0);
  const [running, setRunning] = useState<{ done: number; created: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ type: "decision" as MemoryType, title: "", content: "", occurredAt: "" });
  const [saving, setSaving] = useState(false);
  const confirm = useConfirm();
  const compact = useIsCompact();

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (type !== "all") params.set("type", type);
    if (query.trim()) params.set("q", query.trim());
    try {
      const data = await apiFetch<MemoryPage>(`/api/projects/${projectId}/memory?${params}`);
      setLoadError(null);
      setItems(data.items);
      setCounts(data.counts);
      setPending(data.pendingDocuments);
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load this project's memory."));
    }
  }, [projectId, type, query]);

  useEffect(() => {
    const t = setTimeout(load, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  // Reads pending documents a few at a time until none are left.
  const runExtraction = async () => {
    setRunning({ done: 0, created: 0 });
    let done = 0, created = 0;
    try {
      for (let i = 0; i < 40; i++) {
        const data = await apiFetch<ExtractResult>(`/api/projects/${projectId}/memory/extract`, { method: "POST" });
        done += data.processed;
        created += data.created;
        setRunning({ done, created });
        setPending(data.remaining);
        if (data.remaining === 0 || data.processed === 0) break;
      }
      toast.success(`Read ${done} document${done === 1 ? "" : "s"}`, {
        description: created > 0 ? `${created} new memor${created === 1 ? "y" : "ies"} recorded.` : "Nothing new to record.",
      });
    } catch (err) {
      toast.error("Couldn't finish updating memory", { description: errorMessage(err) });
    } finally {
      setRunning(null);
      await load();
      onChanged();
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) { setFormError("Give the memory a title."); return; }
    setSaving(true); setFormError(null);
    try {
      await apiFetch(`/api/projects/${projectId}/memory`, {
        method: "POST",
        json: { ...draft, title: draft.title.trim(), content: draft.content.trim(), occurredAt: draft.occurredAt || null },
      });
      toast.success("Memory added");
      setAdding(false);
      setDraft({ type: "decision", title: "", content: "", occurredAt: "" });
      load(); onChanged();
    } catch (err) {
      setFormError(errorMessage(err, "Couldn't save this memory. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (m: Memory) => {
    const ok = await confirm({
      title: "Delete this memory?",
      description: `"${m.title}" is removed from the project's memory, and Corely stops using it in answers.${m.manual ? "" : " It isn't added back unless its document changes."} This can't be undone.`,
      confirmLabel: "Delete memory",
      tone: "danger",
    });
    if (!ok) return;
    setDeleting(m.id);
    try {
      await apiFetch(`/api/projects/${projectId}/memory/${m.id}`, { method: "DELETE" });
      toast.success("Memory deleted");
      load(); onChanged();
    } catch (err) {
      toast.error("Couldn't delete this memory", { description: errorMessage(err) });
    } finally {
      setDeleting(null);
    }
  };

  // Group the timeline by month.
  const groups = useMemo(() => {
    const map = new Map<string, Memory[]>();
    for (const m of items ?? []) {
      const k = format(new Date(m.occurredAt), "MMMM yyyy");
      map.set(k, [...(map.get(k) ?? []), m]);
    }
    return Array.from(map.entries());
  }, [items]);

  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <div className="pj-stack">
      <UrlParamSync<"all" | MemoryType> name="type" value={type} onChange={setType} values={TYPE_VALUES} defaultValue="all" />
      {pending > 0 && canManage && (
        <div className="ui-card pj-banner" role="status">
          <div className="pj-list-row pj-wrap">
            <div className="pj-ident">
              <span className="ui-icon-well ui-icon-well--sm ui-icon-well--accent"><Sparkles /></span>
              <div>
                <span className="pj-name">{pending} document{pending === 1 ? "" : "s"} not read yet</span>
                <span className="pj-sub">Corely reads new and changed documents for decisions, risks and milestones after each sync. You can also do it now.</span>
              </div>
            </div>
            <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={runExtraction} disabled={!!running}>
              {running ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {running ? `Reading… ${running.done} done` : "Update memory"}
            </button>
          </div>
        </div>
      )}

      {compact && (
        <ChipRow<"all" | MemoryType>
          label="Filter by type"
          value={type}
          onChange={setType}
          chips={[
            { value: "all", label: "All", count: total },
            ...(Object.keys(MEMORY_META) as MemoryType[]).map(t => ({ value: t, label: MEMORY_META[t].plural, count: counts[t] ?? 0 })),
          ]}
        />
      )}
      <FilterToolbar
        leading={compact ? undefined : (
          <SegmentedControl<"all" | MemoryType>
            label="Filter by type"
            size="sm"
            value={type}
            onChange={setType}
            segments={[
              { value: "all", label: "All", count: total },
              ...(Object.keys(MEMORY_META) as MemoryType[]).map(t => ({ value: t, label: MEMORY_META[t].plural, count: counts[t] ?? 0 })),
            ]}
          />
        )}
        search={{ value: query, onChange: setQuery, placeholder: "Search memory" }}
        actions={canManage && (
          <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setAdding(v => !v)}>
            <Plus /> Add memory
          </button>
        )}
      />

      {adding && (
        <form className="ui-card" onSubmit={save}>
          <div className="ui-card-header">
            <span className="type-heading">Add a memory</span>
            <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => setAdding(false)} aria-label="Close"><X size={14} /></button>
          </div>
          <div className="ui-card-body pj-stack">
            {formError && <div className="pj-error" role="alert">{formError}</div>}
            <div className="pj-row">
              <div className="pj-field">
                <label htmlFor="mem-type">Type</label>
                <Select
                  id="mem-type"
                  value={draft.type}
                  onChange={v => setDraft(d => ({ ...d, type: v as MemoryType }))}
                  options={(Object.keys(MEMORY_META) as MemoryType[]).map(t => ({ value: t, label: MEMORY_META[t].label }))}
                />
              </div>
              <div className="pj-field">
                <label htmlFor="mem-date">Date</label>
                <input id="mem-date" type="date" className="ui-input" value={draft.occurredAt} onChange={e => setDraft(d => ({ ...d, occurredAt: e.target.value }))} />
              </div>
            </div>
            <div className="pj-field">
              <label htmlFor="mem-title">Title</label>
              <input id="mem-title" className="ui-input" value={draft.title} maxLength={140} required onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} placeholder="We chose Postgres over MongoDB" />
            </div>
            <div className="pj-field">
              <label htmlFor="mem-content">Details</label>
              <textarea id="mem-content" className="ui-input" rows={3} maxLength={2000} value={draft.content} onChange={e => setDraft(d => ({ ...d, content: e.target.value }))} placeholder="Why, who decided, and anything else worth remembering." />
            </div>
            <div className="pj-form-actions">
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setAdding(false)}>Cancel</button>
              <button type="submit" className="ui-btn ui-btn--primary" disabled={saving || !draft.title.trim()}>{saving && <Loader2 className="animate-spin" />} Save memory</button>
            </div>
          </div>
        </form>
      )}

      {loadError ? (
        <div className="ui-card">
          <ErrorState title="Couldn't load project memory" message={loadError} onRetry={load} />
        </div>
      ) : items === null ? (
        <div className="pj-stack">{[0, 1, 2].map(i => <div key={i} className="ui-skeleton pj-skel-memory" />)}</div>
      ) : items.length === 0 ? (
        <div className="ui-card">
          <EmptyState
            icon={<Brain />}
            title={total === 0 ? "No project memory yet" : "Nothing matches"}
            description={
              total === 0
                ? "Link sources on the Sources tab. Corely then reads the project's documents and records its decisions, risks, milestones and open questions here."
                : "Try another type or search term."
            }
          />
        </div>
      ) : (
        <div className="pj-timeline">
          {groups.map(([month, list]) => (
            <section key={month} className="pj-month">
              <h3 className="type-label pj-month__label">{month}</h3>
              <div className="ui-card pj-list">
                {list.map(m => {
                  const Meta = MEMORY_META[m.type] ?? MEMORY_META.fact;
                  return (
                    <article key={m.id} className="pj-memory">
                      <span className={`pj-memory__icon pj-memory__icon--${m.type}`} aria-hidden="true"><Meta.icon /></span>
                      <div className="pj-memory__body">
                        <div className="pj-memory__head">
                          <span className="pj-memory__type">{Meta.label}</span>
                          <span className="pj-sub">{format(new Date(m.occurredAt), "d MMM yyyy")}</span>
                        </div>
                        <h4 className="pj-memory__title">{m.title}</h4>
                        {m.content && m.content !== m.title && <p className="pj-memory__text">{m.content}</p>}
                        <div className="pj-memory__foot">
                          {m.manual ? (
                            <span className="ui-badge ui-badge--neutral">Added by {m.source.name}</span>
                          ) : m.source.url ? (
                            <a className="pj-source-chip" href={m.source.url} target="_blank" rel="noreferrer">
                              <SourceLogo type={m.source.type} size={12} tile={false} />
                              {SOURCE_LABEL[m.source.type] ?? m.source.type} · {m.source.title} <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="pj-source-chip"><SourceLogo type={m.source.type} size={12} tile={false} />{SOURCE_LABEL[m.source.type] ?? m.source.type} · {m.source.title}</span>
                          )}
                          {!m.manual && <StatusBadge tone={FRESH_TONE[m.freshness.label]} dot>{m.freshness.label} · {m.freshness.score}%</StatusBadge>}
                          {m.confidence !== null && m.confidence < 0.6 && <span className="pj-sub">Low confidence</span>}
                        </div>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          className="ui-icon-btn ui-icon-btn--sm pj-memory__delete"
                          onClick={() => remove(m)}
                          disabled={deleting === m.id}
                          aria-label={`Delete memory: ${m.title}`}
                        >
                          {deleting === m.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

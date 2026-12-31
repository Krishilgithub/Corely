"use client";

import { useCallback, useEffect, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowRight, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { ErrorState } from "@/components/ui/feedback";
import { ListGroup, ListRow, type ListTone } from "@/components/ui/list-group";
import { useIsCompact } from "@/lib/mobile";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { MEMORY_META } from "./ProjectMemory";
import { useAuth } from "../../../lib/auth-context";

type Summary = { summary: string | null; summaryAt: string | null };

/** The generated project summary (AI-15): written from the project's memory, refreshed when its documents change. */
function ProjectSummary({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("projects:manage");
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setError(null);
    apiFetch<Summary>(`/api/projects/${projectId}/refresh/summary`)
      .then(d => { if (alive) setData(d); })
      .catch(err => { if (alive) setError(errorMessage(err)); });
    return () => { alive = false; };
  }, [projectId, refreshKey, attempt]);

  const regenerate = async () => {
    setBusy(true);
    try {
      setData(await apiFetch<Summary>(`/api/projects/${projectId}/refresh/summary`, { method: "POST" }));
      toast.success("Summary updated");
    } catch (err) {
      toast.error("Couldn't update the summary", { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ui-card pj-summary" aria-labelledby="pj-summary-title">
      <div className="ui-card-header">
        <h2 id="pj-summary-title" className="type-heading pj-hl-title">
          <span className="pj-memory__icon pj-memory__icon--decision pj-hl-icon" aria-hidden="true"><Sparkles /></span>
          Summary
        </h2>
        {canManage && (
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={regenerate} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            {data?.summary ? "Refresh" : "Write summary"}
          </button>
        )}
      </div>
      <div className="ui-card-body">
        {error ? (
          <ErrorState compact title="Couldn't load the summary" message={error} onRetry={() => setAttempt(a => a + 1)} />
        ) : data === null ? (
          <div className="pj-stack">{[0, 1].map(i => <div key={i} className="ui-skeleton pj-skel-line" />)}</div>
        ) : data.summary ? (
          <div className="pj-stack">
            <p className="type-body pj-summary__text">{data.summary}</p>
            {data.summaryAt && (
              <p className="pj-sub">Written by Noviant from this project&apos;s memory {formatDistanceToNow(new Date(data.summaryAt), { addSuffix: true })}. Only content everyone in the workspace can see is used.</p>
            )}
          </div>
        ) : (
          <span className="pj-sub">No summary yet. Noviant writes one from the project&apos;s decisions, risks and milestones once its documents have been read.</span>
        )}
      </div>
    </section>
  );
}

type Item = { id: string; type: "decision" | "risk" | "milestone"; title: string; occurredAt: string; source: { name: string; title: string | null } };
type SectionState = { items: Item[] | null; error: string | null };

const SECTIONS = [
  { type: "decision", title: "Decisions", empty: "No decisions recorded yet." },
  { type: "risk", title: "Open risks", empty: "No risks recorded." },
  { type: "milestone", title: "Milestones", empty: "No milestones recorded yet." },
] as const;

const TONE: Record<Item["type"], ListTone> = { decision: "accent", risk: "red", milestone: "green" };

const EMPTY: Record<string, SectionState> = {
  decision: { items: null, error: null },
  risk: { items: null, error: null },
  milestone: { items: null, error: null },
};

/** Overview cards: the newest decisions, risks and milestones of a project. */
export default function ProjectHighlights({ projectId, onOpenMemory, refreshKey }: { projectId: string; onOpenMemory: () => void; refreshKey: number }) {
  const [data, setData] = useState<Record<string, SectionState>>(EMPTY);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setData(EMPTY);
    for (const s of SECTIONS) {
      apiFetch<{ items: Item[] }>(`/api/projects/${projectId}/memory?type=${s.type}&limit=5`)
        .then(d => { if (alive) setData(prev => ({ ...prev, [s.type]: { items: d.items, error: null } })); })
        .catch(err => { if (alive) setData(prev => ({ ...prev, [s.type]: { items: null, error: errorMessage(err) } })); });
    }
    return () => { alive = false; };
  }, [projectId, refreshKey, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);
  const compact = useIsCompact();

  // Phones: one inset grouped list per kind, newest first, with a "See all" row.
  if (compact) {
    return (
      <div className="pj-hl-groups">
        <ProjectSummary projectId={projectId} refreshKey={refreshKey} />
        {SECTIONS.map(s => {
          const Icon = MEMORY_META[s.type].icon;
          const { items, error } = data[s.type];
          return (
            <ListGroup key={s.type} title={s.title}>
              {error ? (
                <ErrorState compact title={`Couldn't load ${s.title.toLowerCase()}`} message={error} onRetry={retry} />
              ) : items === null ? (
                <div className="ui-card-body pj-stack">{[0, 1].map(i => <div key={i} className="ui-skeleton pj-skel-line" />)}</div>
              ) : items.length === 0 ? (
                <p className="pj-hl-empty">{s.empty}</p>
              ) : (
                <>
                  {items.map(m => (
                    <ListRow
                      key={m.id}
                      icon={Icon}
                      tone={TONE[s.type]}
                      label={m.title}
                      hint={`${format(new Date(m.occurredAt), "d MMM yyyy")} · ${m.source.title ?? m.source.name}`}
                    />
                  ))}
                  <ListRow className="pj-hl-more" label={`See all ${s.title.toLowerCase()}`} onClick={onOpenMemory} />
                </>
              )}
            </ListGroup>
          );
        })}
      </div>
    );
  }

  return (
    <>
    <ProjectSummary projectId={projectId} refreshKey={refreshKey} />
    <div className="pj-highlights">
      {SECTIONS.map(s => {
        const Icon = MEMORY_META[s.type].icon;
        const { items, error } = data[s.type];
        return (
          <section key={s.type} className="ui-card" aria-labelledby={`pj-hl-${s.type}`}>
            <div className="ui-card-header">
              <h2 id={`pj-hl-${s.type}`} className="type-heading pj-hl-title">
                <span className={`pj-memory__icon pj-memory__icon--${s.type} pj-hl-icon`} aria-hidden="true"><Icon /></span>
                {s.title}
              </h2>
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={onOpenMemory}>
                View all<span className="sr-only"> {s.title.toLowerCase()}</span> <ArrowRight />
              </button>
            </div>
            {error ? (
              <ErrorState compact title={`Couldn't load ${s.title.toLowerCase()}`} message={error} onRetry={retry} />
            ) : items === null ? (
              <div className="ui-card-body pj-stack">{[0, 1].map(i => <div key={i} className="ui-skeleton pj-skel-line" />)}</div>
            ) : items.length === 0 ? (
              <div className="ui-card-body"><span className="pj-sub">{s.empty}</span></div>
            ) : (
              <ul className="pj-list pj-plain-list">
                {items.map(m => (
                  <li key={m.id} className="pj-list-row pj-hl-row">
                    <div className="pj-min0">
                      <div className="type-body pj-hl-item">{m.title}</div>
                      <div className="pj-sub">{format(new Date(m.occurredAt), "d MMM yyyy")} · {m.source.title ?? m.source.name}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
    </>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  EyeOff,
  FileText,
  Brain,
  FolderKanban,
  GitBranch,
  Lightbulb,
  Loader2,
  MessageSquare,
  RotateCcw,
  Sparkles,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { StatTile } from "@/components/ui/stat-tile";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { askHref, insightQuestion } from "@/lib/ask-links";
import { useRefreshHandler } from "@/lib/mobile";
import { formatTimeAgo } from "../../components/time-ago";

export interface ContentInsight {
  id: string;
  kind: string;
  title: string;
  body: string;
  severity: string;
  status: string;
  dismissed: boolean;
  projectId: string | null;
  project: { id: string; name: string } | null;
  evidence: Array<{ documentId?: string | null; memoryId?: string | null; title: string; url?: string | null; quote?: string | null }>;
  createdAt: string;
  updatedAt: string;
}

interface ContentResponse {
  insights: ContentInsight[];
  generation: { configured: boolean; lastRun: { status: string; runAt: string; finishedAt: string | null; failed: boolean } | null };
}

export const KIND_META: Record<string, { label: string; icon: LucideIcon }> = {
  blocker: { label: "Blocker", icon: AlertOctagon },
  risk: { label: "Risk", icon: AlertTriangle },
  contradiction: { label: "Contradiction", icon: GitBranch },
  stale: { label: "Stale knowledge", icon: Clock },
  decision: { label: "Decision", icon: CheckCircle2 },
  trend: { label: "Trend", icon: TrendingUp },
};

export function severityTone(severity: string): StatusTone {
  if (severity === "critical" || severity === "high") return "error";
  if (severity === "medium") return "warning";
  return "neutral";
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Evidence links for one insight: the documents or memories it is based on, with the quoted words. */
export function EvidenceList({ evidence }: { evidence: ContentInsight["evidence"] }) {
  return (
    <ul className="in-evidence" aria-label="Evidence">
      {evidence.map((e, i) => {
        const href = e.url && /^https?:\/\//i.test(e.url) ? e.url : e.memoryId ? `/dashboard/memory?memory=${e.memoryId}` : null;
        return (
          <li key={`${e.documentId ?? e.memoryId ?? i}`} className="in-evidence__item">
            <span className="in-evidence__icon" aria-hidden="true">
              {e.memoryId && !e.documentId ? <Brain size={13} /> : <FileText size={13} />}
            </span>
            <span className="in-evidence__text">
            {href ? (
              href.startsWith("/") ? (
                <Link href={href} className="in-evidence__link">{e.title}</Link>
              ) : (
                <a href={href} target="_blank" rel="noopener noreferrer" className="in-evidence__link">
                  {e.title} <ExternalLink size={11} aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              )
            ) : (
              <span className="in-evidence__link in-evidence__link--plain">{e.title}</span>
            )}
            {e.quote && <q className="in-evidence__quote">{e.quote}</q>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The content-insights view of the Insights page (AI-05). */
export function ContentInsights({ canWrite }: { canWrite: boolean }) {
  const [data, setData] = useState<ContentResponse | null>(null);
  // Every insight, open and resolved, for the KPI row and the breakdown (not just the filtered list).
  const [all, setAll] = useState<ContentInsight[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("open");
  const [kind, setKind] = useState("");
  const [showDismissed, setShowDismissed] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [queueing, setQueueing] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ status });
      if (kind) params.set("kind", kind);
      if (showDismissed) params.set("dismissed", "1");
      const [list, everything] = await Promise.all([
        apiFetch<ContentResponse>(`/api/insights/content?${params}`),
        apiFetch<ContentResponse>("/api/insights/content?status=all"),
      ]);
      setData(list);
      setAll(everything.insights);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load insights."));
    } finally {
      setLoading(false);
    }
  }, [status, kind, showDismissed]);

  useEffect(() => { load(); }, [load]);
  useRefreshHandler(() => load());

  // Digest links: /dashboard/insights?insight=<id>
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("insight");
    if (!id) return;
    setHighlight(id);
    setStatus("all");
    setShowDismissed("1");
    url.searchParams.delete("insight");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, []);
  useEffect(() => {
    if (highlight && data) document.getElementById(`insight-${highlight}`)?.scrollIntoView({ block: "center" });
  }, [highlight, data]);

  const act = async (insight: ContentInsight, action: "dismiss" | "undismiss" | "resolve" | "reopen") => {
    setBusy(insight.id);
    try {
      await apiFetch(`/api/insights/${insight.id}`, { method: "POST", json: { action } });
      const msg = { dismiss: "Hidden for you", undismiss: "Shown again", resolve: "Marked as resolved for everyone", reopen: "Reopened" }[action];
      toast.success(msg);
      await load();
    } catch (err) {
      toast.error("Couldn't update this insight", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const generate = async () => {
    setQueueing(true);
    try {
      const res = await apiFetch<{ alreadyQueued: boolean }>("/api/insights/generate", { method: "POST" });
      toast.success(res.alreadyQueued ? "A run is already queued" : "Looking for new insights", {
        description: "This runs in the background and usually takes a minute or two. Refresh to see new insights.",
      });
      await load();
    } catch (err) {
      toast.error("Couldn't start a run", { description: errorMessage(err) });
    } finally {
      setQueueing(false);
    }
  };

  const insights = useMemo(() => data?.insights ?? [], [data]);
  const stats = useMemo(() => {
    const open = (all ?? []).filter((i) => i.status === "open" && !i.dismissed);
    return {
      open: open.length,
      high: open.filter((i) => i.severity === "critical" || i.severity === "high").length,
      blockers: open.filter((i) => i.kind === "blocker" || i.kind === "risk").length,
      resolved: (all ?? []).filter((i) => i.status === "resolved").length,
      byKind: Object.entries(KIND_META).map(([key, m]) => ({ key, ...m, n: open.filter((i) => i.kind === key).length })),
    };
  }, [all]);
  const kindMax = Math.max(1, ...stats.byKind.map((k) => k.n));
  const lastRun = data?.generation.lastRun;
  const configured = data?.generation.configured ?? true;

  return (
    <section className="in-content" aria-label="Content insights" aria-busy={loading}>
      <div className="in-kpis">
        <StatTile
          icon={<Lightbulb />}
          label="Open insights"
          value={all ? stats.open : "–"}
          loading={!all && loading}
          note={stats.open > 0 ? "Need a look" : "All clear"}
          noteTone={stats.open > 0 ? "warning" : "success"}
        />
        <StatTile
          icon={<AlertOctagon />}
          well={stats.high > 0 ? "warning" : "neutral"}
          label="High severity"
          value={all ? stats.high : "–"}
          loading={!all && loading}
          note="Critical or high"
          noteTone={stats.high > 0 ? "error" : "neutral"}
        />
        <StatTile
          icon={<AlertTriangle />}
          well="neutral"
          label="Blockers and risks"
          value={all ? stats.blockers : "–"}
          loading={!all && loading}
          note="Open now"
        />
        <StatTile
          icon={<CheckCircle2 />}
          well="success"
          label="Resolved"
          value={all ? stats.resolved : "–"}
          loading={!all && loading}
          note="By your team"
          noteTone={stats.resolved > 0 ? "success" : "neutral"}
        />
      </div>

      <div className="in-layout">
      <div className="in-main">
      <div className="in-content__bar">
        <FilterToolbar
          filters={[
            {
              id: "status",
              label: "Status",
              options: [
                { value: "resolved", label: "Resolved" },
                { value: "all", label: "Open and resolved" },
              ],
              value: status,
              onChange: setStatus,
              emptyValue: "open",
            },
            {
              id: "kind",
              label: "Kind",
              options: Object.entries(KIND_META).map(([value, m]) => ({ value, label: m.label })),
              value: kind,
              onChange: setKind,
            },
            {
              id: "dismissed",
              label: "Hidden",
              options: [{ value: "1", label: "Include ones I hid" }],
              value: showDismissed,
              onChange: setShowDismissed,
            },
          ]}
          actions={
            canWrite ? (
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={generate} disabled={queueing || !configured}>
                {queueing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
                Find insights now
              </button>
            ) : undefined
          }
        />
      </div>

      {error && !data ? (
        <ErrorState title="Couldn't load insights" message={error} onRetry={load} />
      ) : !data ? (
        <div className="in-content__list">{[0, 1, 2].map((i) => <div key={i} className="ui-skeleton in-content__skeleton" />)}</div>
      ) : insights.length === 0 ? (
        <EmptyState
          icon={<Lightbulb />}
          title={status === "open" ? "No open insights" : "Nothing here"}
          description={
            status === "open"
              ? "Noviant looks for blockers, risks, contradicting decisions and stale knowledge after each sync. Nothing needs your attention right now."
              : "Try another filter."
          }
        />
      ) : (
        <ul className="in-content__list">
          {insights.map((i) => {
            const meta = KIND_META[i.kind] ?? { label: cap(i.kind), icon: Lightbulb };
            const Icon = meta.icon;
            return (
              <li
                key={i.id}
                id={`insight-${i.id}`}
                data-severity={i.severity}
                className={`ui-card in-card${highlight === i.id ? " in-card--highlight" : ""}${i.status === "resolved" || i.dismissed ? " in-card--muted" : ""}`}
              >
                <div className="in-card__head">
                  <span className="in-sev-icon" data-severity={i.severity} aria-hidden="true"><Icon size={16} /></span>
                  <div className="in-card__titles">
                    <div className="in-card__badges">
                      <StatusBadge tone={severityTone(i.severity)} dot>{cap(i.severity)}</StatusBadge>
                      <span className="in-card__kind">{meta.label}</span>
                      {i.status === "resolved" && <StatusBadge tone="success">Resolved</StatusBadge>}
                      {i.dismissed && <span className="ui-badge ui-badge--neutral">Hidden for you</span>}
                      {i.project && (
                        <Link href={`/dashboard/projects/${i.project.id}`} className="in-card__project">
                          <FolderKanban size={12} aria-hidden="true" /> {i.project.name}
                        </Link>
                      )}
                      <span className="type-caption in-card__time">{formatTimeAgo(i.updatedAt)}</span>
                    </div>
                    <h3 className="in-card__title">{i.title}</h3>
                  </div>
                </div>
                <p className="in-card__body">{i.body}</p>
                {i.evidence.length > 0 && (
                  <div className="in-card__evidence">
                    <span className="type-eyebrow in-card__evidence-label">
                      Evidence <span className="tabular">· {i.evidence.length}</span>
                    </span>
                    <EvidenceList evidence={i.evidence} />
                  </div>
                )}
                <div className="in-card__actions">
                  <Link href={askHref(insightQuestion(i))} className="ui-btn ui-btn--ghost ui-btn--sm">
                    <MessageSquare aria-hidden="true" /> Ask Noviant
                  </Link>
                  {i.dismissed ? (
                    <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={busy === i.id} onClick={() => act(i, "undismiss")}>
                      <RotateCcw aria-hidden="true" /> Show again
                    </button>
                  ) : (
                    <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={busy === i.id} onClick={() => act(i, "dismiss")}>
                      <EyeOff aria-hidden="true" /> Hide for me
                    </button>
                  )}
                  {canWrite &&
                    (i.status === "resolved" ? (
                      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={busy === i.id} onClick={() => act(i, "reopen")}>
                        <RotateCcw aria-hidden="true" /> Reopen
                      </button>
                    ) : (
                      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={busy === i.id} onClick={() => act(i, "resolve")}>
                        <CheckCircle2 aria-hidden="true" /> Resolve for everyone
                      </button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      </div>

      <aside className="ui-card in-rail" aria-label="Insights overview">
        <section className="in-rail__section" aria-labelledby="in-kind-title">
          <h3 id="in-kind-title" className="in-rail__heading">Open by kind</h3>
          <ul className="in-kind-bars">
            {stats.byKind.map((k) => {
              const Icon = k.icon;
              return (
                <li key={k.key}>
                  <button
                    type="button"
                    className="in-kind-bar"
                    aria-pressed={kind === k.key}
                    data-empty={k.n === 0 || undefined}
                    onClick={() => setKind(kind === k.key ? "" : k.key)}
                  >
                    <span className="in-kind-bar__line">
                      <Icon size={14} aria-hidden="true" />
                      <span>{k.label}</span>
                      <b className="tabular">{k.n}</b>
                    </span>
                    <span className="in-kind-bar__track" aria-hidden="true">
                      <span data-kind={k.key} style={{ width: `${(k.n / kindMax) * 100}%` }} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        <section className="in-rail__section" aria-labelledby="in-how-title">
          <h3 id="in-how-title" className="in-rail__heading">How Noviant finds these</h3>
        <p className="type-caption in-rail__text">
          {!configured
            ? "Content insights need an AI key on the server (ANTHROPIC_API_KEY). Ask your administrator."
            : lastRun
              ? lastRun.failed
                ? "The last run failed. It runs again after the next sync and every night."
                : lastRun.status === "queued" || lastRun.status === "running"
                  ? "A run is in progress."
                  : `Last checked ${lastRun.finishedAt ? formatTimeAgo(lastRun.finishedAt) : "recently"}. Runs after syncs and every night.`
              : "Runs after your sources sync and every night."}
          {" "}Built only from content everyone in the workspace can see.
        </p>
        </section>
      </aside>
      </div>
    </section>
  );
}

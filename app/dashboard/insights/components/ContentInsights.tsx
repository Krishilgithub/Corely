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
import { apiFetch, errorMessage } from "@/lib/client-api";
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

/** Most severe first: the order of the summary strip. */
const SEVERITIES = ["critical", "high", "medium", "low"] as const;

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
      setData(await apiFetch<ContentResponse>(`/api/insights/content?${params}`));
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
  // Severity counts for the list as filtered now (not a workspace-wide total).
  const severityCounts = useMemo(
    () => SEVERITIES.map((sev) => ({ sev, n: insights.filter((i) => i.severity === sev).length })).filter((x) => x.n > 0),
    [insights]
  );
  const lastRun = data?.generation.lastRun;
  const configured = data?.generation.configured ?? true;

  return (
    <section className="in-content" aria-label="Content insights" aria-busy={loading}>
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
        <p className="type-caption in-content__meta">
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
        {severityCounts.length > 0 && (
          <ul className="in-sev-strip" aria-label="Insights in this list by severity">
            {severityCounts.map(({ sev, n }) => (
              <li key={sev} className="in-sev-strip__item" data-severity={sev}>
                <span className="in-sev-strip__dot" aria-hidden="true" />
                <span className="in-sev-strip__n tabular">{n}</span>
                {cap(sev)}
              </li>
            ))}
          </ul>
        )}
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
              ? "Corely looks for blockers, risks, contradicting decisions and stale knowledge after each sync. Nothing needs your attention right now."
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
    </section>
  );
}

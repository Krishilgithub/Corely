"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronRight,
  Database,
  FlaskConical,
  Link2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Workflow,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge, toneForStatus } from "@/components/ui/status-badge";
import { ErrorState } from "@/components/ui/feedback";
import { SourceLogo } from "@/components/ui/source-logo";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { connectorFor } from "../sources/components/catalog";
import type { PipelineData } from "./types";

/** Fast while something is moving, slower when the pipeline is idle. */
const FAST_MS = 2000;
const IDLE_MS = 8000;
/** A queued job older than this means nothing is running the queue. */
const STALLED_MS = 10 * 60_000;

const ago = (iso: string | null) => (iso ? `${formatDistanceToNowStrict(new Date(iso))} ago` : "never");
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

type Stage = {
  key: string;
  step: number;
  title: string;
  icon: ReactNode;
  value: number;
  label: string;
  note: ReactNode;
  href: string;
  live: boolean;
};

function stagesOf(d: PipelineData): Stage[] {
  const { connect, sync, index, ask, remember, act } = d.stages;
  return [
    {
      key: "connect",
      step: 1,
      title: "Connect",
      icon: <Link2 aria-hidden="true" />,
      value: connect.sources,
      label: connect.sources === 1 ? "tool connected" : "tools connected",
      note: connect.errors ? `${connect.errors} with errors` : connect.syncing ? `${connect.syncing} syncing now` : "Read-only access",
      href: "/dashboard/sources",
      live: connect.syncing > 0,
    },
    {
      key: "sync",
      step: 2,
      title: "Sync",
      icon: <RefreshCw aria-hidden="true" />,
      value: sync.runs30d,
      label: sync.runs30d === 1 ? "sync run, 30 days" : "sync runs, 30 days",
      note: `Last sync ${ago(sync.lastSyncedAt)}`,
      href: "/dashboard/sources",
      live: connect.syncing > 0,
    },
    {
      key: "index",
      step: 3,
      title: "Index",
      icon: <Database aria-hidden="true" />,
      value: index.indexed,
      label: index.indexed === 1 ? "document searchable" : "documents searchable",
      note:
        index.pending > 0
          ? `${index.pending} waiting to index`
          : `${plural(index.chunks, "passage")} · ${index.chunks > 0 && index.withVectors === 0 ? "keyword search" : "meaning + keyword search"}`,
      href: "/dashboard/sources",
      live: index.pending > 0 || connect.syncing > 0,
    },
    {
      key: "ask",
      step: 4,
      title: "Ask",
      icon: <MessageSquare aria-hidden="true" />,
      value: ask.answers30d,
      label: ask.answers30d === 1 ? "answer, 30 days" : "answers, 30 days",
      note: "Cited, permission-aware",
      href: "/dashboard/ask-corely",
      live: false,
    },
    {
      key: "remember",
      step: 5,
      title: "Remember",
      icon: <Brain aria-hidden="true" />,
      value: remember.memories,
      label: remember.memories === 1 ? "decision or fact" : "decisions and facts",
      note: `${plural(remember.openInsights, "open insight")}${remember.superseded ? ` · ${remember.superseded} replaced` : ""}`,
      href: "/dashboard/memory",
      live: false,
    },
    {
      key: "act",
      step: 6,
      title: "Act",
      icon: <Zap aria-hidden="true" />,
      value: act.automations,
      label: act.automations === 1 ? "automation" : "automations",
      note: act.pendingApprovals ? `${act.pendingApprovals} waiting for approval` : `${plural(act.runs30d, "run")}, 30 days`,
      href: act.pendingApprovals ? "/dashboard/approvals" : "/dashboard/workflows",
      live: act.pendingApprovals > 0 || act.waiting > 0,
    },
  ];
}

const FEED_ICON: Record<PipelineData["feed"][number]["stage"], ReactNode> = {
  sync: <RefreshCw size={14} aria-hidden="true" />,
  index: <Database size={14} aria-hidden="true" />,
  act: <Workflow size={14} aria-hidden="true" />,
  approve: <ShieldCheck size={14} aria-hidden="true" />,
};

const STATUS_TEXT: Record<string, string> = {
  waiting_approval: "Waiting",
  executed: "Done",
  succeeded: "Done",
  indexed: "Indexed",
};

export default function PipelineBoard() {
  const [data, setData] = useState<PipelineData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"sync" | "reset" | "open" | null>(null);
  const confirm = useConfirm();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await apiFetch<PipelineData>("/api/pipeline", { cache: "no-store" });
      setData(next);
      setError(null);
      return next;
    } catch (err) {
      setError(errorMessage(err, "Couldn't load the pipeline."));
      return null;
    }
  }, []);

  // Poll while the tab is visible: fast while sources sync or documents index, slower when idle.
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      const next = document.visibilityState === "visible" ? await load() : null;
      if (stopped) return;
      const moving = next ? stagesOf(next).some((s) => s.live) : false;
      timer.current = setTimeout(tick, moving ? FAST_MS : IDLE_MS);
    };
    void tick();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const kick = () => {
    // Pull the next poll forward so the change shows at once.
    if (timer.current) clearTimeout(timer.current);
    window.setTimeout(() => void load(), 600);
  };

  const syncAll = async () => {
    setBusy("sync");
    try {
      await apiFetch("/api/demo/sync", { method: "POST" });
      toast.success("Syncing every demo source again");
      kick();
    } catch (err) {
      toast.error("Couldn't start the syncs", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    const ok = await confirm({
      title: "Reset the demo?",
      description: "This removes everything in this demo workspace, including automations and approvals made during the presentation, and loads the sample company again.",
      confirmLabel: "Reset demo",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("reset");
    try {
      await apiFetch("/api/demo/reset", { method: "POST" });
      toast.success("Demo reset", { description: "The sample tools are syncing again." });
      kick();
    } catch (err) {
      toast.error("Couldn't reset the demo", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const openDemo = async () => {
    setBusy("open");
    try {
      await apiFetch("/api/demo", { method: "POST" });
      window.location.assign("/dashboard/pipeline");
    } catch (err) {
      toast.error("Couldn't open the demo workspace", { description: errorMessage(err) });
      setBusy(null);
    }
  };

  if (error && !data) return <ErrorState title="Couldn't load the pipeline" message={error} onRetry={() => void load()} />;

  const demo = data?.workspace.demo ?? false;
  const stages = data ? stagesOf(data) : null;
  const stalled =
    data?.queue.oldestQueuedAt && Date.now() - new Date(data.queue.oldestQueuedAt).getTime() > STALLED_MS ? data.queue.oldestQueuedAt : null;

  return (
    <div className="pl">
      <PageHeader
        title="Pipeline"
        description="How knowledge moves through Corely: tools connect and sync, documents are indexed, people ask, Corely remembers and notices, and automations act with approval."
        actions={
          <>
            {!demo && data && (
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => void openDemo()} disabled={busy === "open"}>
                <FlaskConical size={16} aria-hidden="true" /> {busy === "open" ? "Opening…" : "Open demo workspace"}
              </button>
            )}
            <Link href="/dashboard/sources?add=1" className="ui-btn ui-btn--primary">
              <Plus size={16} aria-hidden="true" /> Connect a tool
            </Link>
          </>
        }
      />

      {demo && (
        <div className="pl-demo" role="note">
          <FlaskConical size={16} aria-hidden="true" className="pl-demo__icon" />
          <p className="pl-demo__text">
            <strong>Demo workspace.</strong> Sample data from Fieldwise, a fictional field-service software company. Tools connect without
            signing in, and actions such as emails, Slack posts and CRM updates are simulated, never sent.
          </p>
          <div className="pl-demo__actions">
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => void syncAll()} disabled={busy !== null}>
              <RefreshCw size={14} aria-hidden="true" /> Sync all again
            </button>
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void reset()} disabled={busy !== null}>
              <RotateCcw size={14} aria-hidden="true" /> Reset demo
            </button>
          </div>
        </div>
      )}

      {/* The six stages as one strip, left to right, with the live ones pulsing. */}
      <ol className="pl-stages" aria-label="Pipeline stages">
        {(stages ?? Array.from({ length: 6 }, () => null)).map((s, i) =>
          s ? (
            <li key={s.key} className="pl-stage" data-live={s.live || undefined}>
              <Link href={s.href} className="pl-stage__link">
                <span className="pl-stage__top">
                  <span className="pl-stage__step">{s.step}</span>
                  <span className="pl-stage__icon">{s.icon}</span>
                  <span className="pl-stage__title">{s.title}</span>
                  {s.live && <span className="pl-pulse" aria-label="In progress" />}
                </span>
                <span className="pl-stage__value">{s.value.toLocaleString()}</span>
                <span className="pl-stage__label">{s.label}</span>
                <span className="pl-stage__note">{s.note}</span>
              </Link>
              {i < 5 && (
                <span className="pl-stage__arrow" aria-hidden="true">
                  <ChevronRight size={14} />
                </span>
              )}
            </li>
          ) : (
            <li key={i} className="pl-stage pl-stage--skel" aria-hidden="true" />
          )
        )}
      </ol>

      <div className="pl-layout">
        <section className="ui-card pl-feed" aria-labelledby="pl-feed-title">
          <header className="ui-card-header">
            <h2 id="pl-feed-title" className="pl-h2">
              Live activity
            </h2>
            <span className="pl-muted">Updates every few seconds</span>
          </header>
          {data && data.feed.length === 0 ? (
            <p className="pl-empty">Nothing has happened yet. Connect a tool and its documents will appear here as they&apos;re indexed.</p>
          ) : (
            <ul className="pl-feed__list">
              {(data?.feed ?? []).map((e) => (
                <li key={e.id} className="pl-event" data-stage={e.stage}>
                  <span className="pl-event__icon">{FEED_ICON[e.stage]}</span>
                  <span className="pl-event__text">{e.text}</span>
                  <StatusBadge tone={toneForStatus(e.status === "executed" || e.status === "succeeded" || e.status === "indexed" ? "success" : e.status === "waiting_approval" ? "pending" : e.status)}>
                    {STATUS_TEXT[e.status] ?? e.status.charAt(0).toUpperCase() + e.status.slice(1).replace("_", " ")}
                  </StatusBadge>
                  <time className="pl-event__time" dateTime={e.at}>
                    {ago(e.at)}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="pl-rail">
          <section className="ui-card pl-card" aria-labelledby="pl-try-title">
            <h2 id="pl-try-title" className="pl-h2">
              Try it
            </h2>
            {data && data.questions.length > 0 ? (
              <ul className="pl-questions">
                {data.questions.map((q) => (
                  <li key={q}>
                    <Link href={`/dashboard/ask-corely?q=${encodeURIComponent(q)}`} className="pl-question">
                      <MessageSquare size={14} aria-hidden="true" />
                      <span>{q}</span>
                      <ArrowRight size={14} aria-hidden="true" className="pl-question__go" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Link href="/dashboard/ask-corely" className="pl-question">
                <MessageSquare size={14} aria-hidden="true" />
                <span>Ask a question about your connected tools</span>
                <ArrowRight size={14} aria-hidden="true" className="pl-question__go" />
              </Link>
            )}
            <div className="pl-links">
              <Link href="/dashboard/workflows" className="pl-link">
                <Workflow size={14} aria-hidden="true" /> Run or build an automation
              </Link>
              <Link href="/dashboard/approvals" className="pl-link">
                <ShieldCheck size={14} aria-hidden="true" /> Approvals
                {data?.stages.act.pendingApprovals ? <span className="pl-count">{data.stages.act.pendingApprovals}</span> : null}
              </Link>
              <Link href="/dashboard/insights" className="pl-link">
                <CheckCircle2 size={14} aria-hidden="true" /> Insights Corely noticed
              </Link>
            </div>
          </section>

          {data && data.stages.connect.types.length > 0 && (
            <section className="ui-card pl-card" aria-labelledby="pl-tools-title">
              <h2 id="pl-tools-title" className="pl-h2">
                Connected tools
              </h2>
              <ul className="pl-tools">
                {data.stages.connect.types.map((t) => (
                  <li key={t} title={connectorFor(t)?.name ?? t}>
                    <SourceLogo type={t} size={18} tileSize={32} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data && (
            <section className="ui-card pl-card" aria-labelledby="pl-queue-title">
              <h2 id="pl-queue-title" className="pl-h2">
                Background jobs
              </h2>
              <dl className="pl-queue">
                <div>
                  <dt>Waiting to run</dt>
                  <dd>{data.queue.queued}</dd>
                </div>
                <div>
                  <dt>Last job finished</dt>
                  <dd>{ago(data.queue.lastFinishedAt)}</dd>
                </div>
              </dl>
              {stalled && (
                <p className="pl-warn">
                  A job has waited since {ago(stalled)}. Scheduled syncs and automations need the job runner (cron) to be running.
                </p>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

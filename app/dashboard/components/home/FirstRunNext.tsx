"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, CheckCircle2, Loader2, Sparkles } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { apiFetch } from "@/lib/client-api";
import type { HomeSource, HomeSuggestion, OnboardingStep } from "../../dashboard-data";

/** How often Home checks a first sync, and when it stops checking. */
const POLL_MS = 4000;
const GIVE_UP_MS = 20 * 60 * 1000;

interface PolledSource {
  id: string;
  name: string;
  type: string;
  status: string;
  itemsIndexed: number;
  lastSyncedAt: string | null;
  errorMessage?: string | null;
}

/** A source's first sync has ended (with or without an error). */
const finished = (s: PolledSource) => Boolean(s.lastSyncedAt) || (s.status !== "syncing" && s.itemsIndexed > 0);

function sourceLine(s: PolledSource): { tone: "busy" | "done" | "error" | "wait"; text: string } {
  const items = `${s.itemsIndexed.toLocaleString()} item${s.itemsIndexed === 1 ? "" : "s"}`;
  if (s.status === "error") return { tone: "error", text: s.errorMessage ? `Stopped: ${s.errorMessage}` : "Stopped with an error" };
  if (s.status === "syncing") return { tone: "busy", text: s.itemsIndexed > 0 ? `Indexing, ${items} so far` : "Indexing…" };
  if (finished(s)) return { tone: "done", text: `Indexed ${items}` };
  return { tone: "wait", text: "Waiting to start" };
}

/**
 * Live view of the first sync: each connected source with its progress, checked every few seconds.
 * When a source finishes, Home reloads so the next step (questions from your content) appears.
 */
function IndexingProgress({ initial, canManage }: { initial: HomeSource[]; canManage: boolean }) {
  const router = useRouter();
  const [sources, setSources] = useState<PolledSource[]>(() =>
    initial.map((s) => ({ ...s, errorMessage: null }))
  );
  const [stopped, setStopped] = useState(false);
  const refreshed = useRef(false);

  useEffect(() => {
    const started = Date.now();
    let timer: number | undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        const { sources: list } = await apiFetch<{ sources: PolledSource[] }>("/api/sources", { cache: "no-store" });
        if (cancelled) return;
        setSources(list);
        if (!refreshed.current && list.some(finished)) {
          refreshed.current = true;
          router.refresh();
          return;
        }
      } catch {
        /* a missed check is fine; try again on the next tick */
      }
      if (Date.now() - started > GIVE_UP_MS) {
        setStopped(true);
        return;
      }
      if (!cancelled) timer = window.setTimeout(tick, POLL_MS);
    };
    timer = window.setTimeout(tick, POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [router]);

  const anyError = sources.some((s) => s.status === "error");

  return (
    <div className="db-start-next" aria-live="polite">
      <div className="db-start-next-head">
        <p className="db-start-next-title">Indexing your sources</p>
        <p className="type-caption">
          The first sync usually takes a few minutes. This updates by itself, so you can keep the page open or come back later.
        </p>
      </div>
      <ul className="db-start-sources">
        {sources.slice(0, 6).map((s) => {
          const line = sourceLine(s);
          return (
            <li key={s.id} className="db-start-source" data-tone={line.tone}>
              <SourceLogo type={s.type} size={16} tileSize={28} />
              <span className="db-start-source-name">{s.name}</span>
              <span className="db-start-source-state type-caption">
                {line.tone === "busy" && <Loader2 className="db-spin" aria-hidden="true" />}
                {line.tone === "done" && <CheckCircle2 aria-hidden="true" />}
                {line.tone === "error" && <AlertTriangle aria-hidden="true" />}
                {line.text}
              </span>
            </li>
          );
        })}
      </ul>
      {(anyError || stopped) && (
        <p className="type-caption">
          {stopped ? "This is taking longer than usual. " : ""}
          {canManage ? (
            <Link href="/dashboard/sources" className="db-inline-link">Open Sources</Link>
          ) : (
            "Ask a workspace admin to check Sources"
          )}
          {canManage ? " to see the details or start the sync again." : "."}
        </p>
      )}
    </div>
  );
}

/** Questions written from the user's own documents; each opens Ask Corely with it. */
function FirstQuestions({ suggestions, fromContent }: { suggestions: HomeSuggestion[]; fromContent: boolean }) {
  const router = useRouter();
  if (suggestions.length === 0) return null;
  return (
    <div className="db-start-next">
      <div className="db-start-next-head">
        <p className="db-start-next-title">Try your first question</p>
        <p className="type-caption">
          {fromContent
            ? "These come from documents Corely just indexed. Each answer links to where it found the facts."
            : "Each answer links to the documents it came from."}
        </p>
      </div>
      <div className="db-start-questions" role="group" aria-label="Questions to try">
        {suggestions.map((q) => (
          <button
            key={q.text}
            type="button"
            className="hm-ask-chip"
            onClick={() => router.push(`/dashboard/ask-corely?q=${encodeURIComponent(q.text)}`)}
          >
            {q.source ? <SourceLogo type={q.source} size={12} tileSize={20} /> : <Sparkles className="hm-ask-chip-icon" aria-hidden="true" />}
            <span>{q.text}</span>
            <ArrowRight className="db-start-q-arrow" aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The guided part of Getting started: what to do for the current step, right under the checklist.
 * Indexing shows live progress; asking shows questions from your own content.
 */
export default function FirstRunNext({
  steps,
  sources,
  suggestions,
  fromContent,
}: {
  steps: OnboardingStep[];
  sources: HomeSource[] | null;
  suggestions: HomeSuggestion[];
  fromContent: boolean;
}) {
  const current = steps.find((s) => !s.done);
  if (!current) return null;
  const canManage = Boolean(steps.find((s) => s.id === "sync")?.allowed);
  if (current.id === "sync" && sources && sources.length > 0) return <IndexingProgress initial={sources} canManage={canManage} />;
  if (current.id === "ask") return <FirstQuestions suggestions={suggestions} fromContent={fromContent} />;
  return null;
}

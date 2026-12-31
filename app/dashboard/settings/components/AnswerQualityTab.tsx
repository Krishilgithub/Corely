"use client";

import { useCallback, useEffect, useState } from "react";
import { Database, Gauge, MessageSquareText, Quote, Search, ThumbsUp, Timer, Zap } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useAuth } from "@/app/lib/auth-context";
import { ErrorState } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatTile } from "@/components/ui/stat-tile";
import type { QualitySummary } from "@/lib/answer-metrics";
import { MANAGE_SETTINGS, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";

type Days = "7" | "30" | "90";
type Response = { days: number } & (({ available: true } & QualitySummary) | { available: false });

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
const secs = (ms: number | null) => (ms === null ? "–" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const score = (v: number | null) => (v === null ? "–" : v.toFixed(2));

/** One plain sentence on what the helpful vs not helpful retrieval scores suggest, or null when there's too little to say. */
function ratingInsight(f: QualitySummary["feedback"]): string | null {
  if (f.helpful < 3 || f.unhelpful < 3 || f.helpfulTopScore === null || f.unhelpfulTopScore === null) return null;
  const gap = f.helpfulTopScore - f.unhelpfulTopScore;
  if (gap > 0.1) {
    return "Answers people found unhelpful had clearly weaker search matches. Noviant often didn't find the right documents: check that the sources people ask about are connected and synced.";
  }
  return "Unhelpful answers had search matches as strong as helpful ones, so the documents were found. Read the notes people left with their ratings to see what the answers got wrong.";
}

function Row({ icon, label, desc, value }: { icon: React.ReactNode; label: string; desc: string; value: string }) {
  return (
    <div className="settings-row">
      <div className="settings-row-left">
        <div className="settings-row-icon" aria-hidden="true">{icon}</div>
        <div>
          <p className="settings-row-label">{label}</p>
          <p className="settings-row-desc">{desc}</p>
        </div>
      </div>
      <div className="settings-row-control">
        <span className="aq-value">{value}</span>
      </div>
    </div>
  );
}

/**
 * Settings → Answer quality: how Ask Noviant's answers are doing (GET /api/answer-quality). Speed,
 * citations, what people rated, and the retrieval scores behind those ratings. Numbers only.
 */
export default function AnswerQualityTab() {
  const { hasPermission } = useAuth();
  const canView = hasPermission(MANAGE_SETTINGS);
  const [days, setDays] = useState<Days>("30");
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await apiFetch<Response>(`/api/answer-quality?days=${days}`, { cache: "no-store" }));
    } catch (err) {
      setError(errorMessage(err, "Couldn't load answer quality."));
    }
  }, [days]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const head = (
    <SettingsSectionHead
      title="Answer quality"
      description="How fast Ask Noviant answers, how well it cites its sources, and what people think of the answers."
    />
  );

  if (!canView) {
    return (
      <div className="settings-stack">
        {head}
        <ReadOnlyNote>Only people who manage workspace settings can see answer quality.</ReadOnlyNote>
      </div>
    );
  }
  if (error) {
    return (
      <div className="settings-stack">
        {head}
        <ErrorState title="Couldn't load answer quality" message={error} onRetry={() => void load()} />
      </div>
    );
  }
  if (!data) return <SettingsSkeleton rows={3} />;

  const picker = (
    <SegmentedControl
      label="Time range"
      size="sm"
      value={days}
      onChange={setDays}
      segments={[
        { value: "7", label: "7 days" },
        { value: "30", label: "30 days" },
        { value: "90", label: "90 days" },
      ]}
    />
  );

  if (!data.available) {
    return (
      <div className="settings-stack">
        {head}
        <EmptyState
          icon={<Gauge />}
          title="Not measured yet"
          description="Answer quality starts counting once this workspace's database has the answer metrics table. Answers keep working in the meantime."
        />
      </div>
    );
  }

  const windowNote = `Last ${data.days} days`;
  const f = data.feedback;
  const insight = ratingInsight(f);

  return (
    <div className="settings-stack">
      {head}
      <div className="aq-toolbar">{picker}</div>

      {data.answers === 0 ? (
        <EmptyState
          icon={<MessageSquareText />}
          title={`No answers in the last ${data.days} days`}
          description="Numbers appear here after people ask questions in Ask Noviant."
        />
      ) : (
        <>
          <div className="db-stats-grid">
            <StatTile icon={<MessageSquareText />} label="Answers" value={data.answers} note={windowNote} />
            <StatTile
              icon={<ThumbsUp />}
              well={f.helpfulRate !== null && f.helpfulRate < 0.6 ? "warning" : "success"}
              label="Rated helpful"
              value={pct(f.helpfulRate)}
              note={f.rated ? `${f.helpful} of ${f.rated} ratings` : "No ratings yet"}
            />
            <StatTile
              icon={<Quote />}
              well="neutral"
              label="Answers with citations"
              value={pct(data.citedRate)}
              note={data.citationIssueRate ? `${pct(data.citationIssueRate)} had a citation problem` : "No citation problems"}
              noteTone={data.citationIssueRate ? "warning" : "success"}
            />
            <StatTile
              icon={<Timer />}
              well="neutral"
              label="Time to answer (p95)"
              value={secs(data.latency.p95)}
              note={`Typical ${secs(data.latency.p50)}, first words ${secs(data.latency.firstTokenP50)}`}
            />
          </div>

          <div className="ui-card settings-card">
            <div className="settings-card-heading aq-card-head">
              <p className="settings-row-label">Ratings and search strength</p>
              <p className="settings-row-desc">
                Each answer starts with a search of your sources. A higher score (0 to 1) means a closer match. Comparing the
                scores behind helpful and unhelpful answers shows whether bad answers come from missing documents or from the
                answer itself.
              </p>
            </div>
            <Row icon={<ThumbsUp size={16} />} label="Helpful answers" desc={`${f.helpful} rated helpful`} value={`Score ${score(f.helpfulTopScore)}`} />
            <Row
              icon={<ThumbsUp size={16} className="aq-flip" />}
              label="Unhelpful answers"
              desc={`${f.unhelpful} rated not helpful`}
              value={`Score ${score(f.unhelpfulTopScore)}`}
            />
            {insight && <p className="aq-insight">{insight}</p>}
            {!insight && (
              <p className="aq-insight aq-insight--muted">
                A comparison appears once at least three answers are rated each way.
              </p>
            )}
          </div>

          <div className="ui-card settings-card">
            <Row
              icon={<Search size={16} />}
              label="Nothing found"
              desc="Questions where Noviant found nothing relevant in the sources the person can read."
              value={pct(data.noAnswerRate)}
            />
            <Row
              icon={<Zap size={16} />}
              label="Prompt cache hits"
              desc="Share of the prompt read from cache. Higher is faster and cheaper."
              value={pct(data.cacheHitRate)}
            />
            <Row
              icon={<Database size={16} />}
              label="Keyword-only searches"
              desc="Searches that fell back to keywords because the embedding service didn't answer."
              value={pct(data.keywordFallbackRate)}
            />
          </div>
        </>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MessageSquareText, ThumbsDown, ThumbsUp } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, LoadMore } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatDate } from "./shared";

type Rating = "positive" | "negative";
type Filter = "all" | Rating;

interface FeedbackItem {
  id: string;
  rating: Rating;
  note: string | null;
  answeredAt: string;
  sessionId: string;
  canOpen: boolean;
  title: string | null;
  question: string | null;
}

interface FeedbackPage {
  totals: { positive: number; negative: number; withNotes: number };
  total: number;
  items: FeedbackItem[];
}

const PAGE_SIZE = 10;

/**
 * Settings → AI: what people said about Ask Corely's answers (thumbs and notes), newest first,
 * so admins can see what to improve. Data from GET /api/answer-feedback (settings:manage).
 */
export default function AnswerFeedbackReview() {
  const [filter, setFilter] = useState<Filter>("all");
  const [notesOnly, setNotesOnly] = useState(false);
  const [data, setData] = useState<FeedbackPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useCallback(
    (offset: number) => {
      const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      if (filter !== "all") p.set("rating", filter);
      if (notesOnly) p.set("notes", "1");
      return `/api/answer-feedback?${p}`;
    },
    [filter, notesOnly]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiFetch<FeedbackPage>(query(0)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!data) return;
    setLoadingMore(true);
    try {
      const next = await apiFetch<FeedbackPage>(query(data.items.length));
      setData({ ...next, items: [...data.items, ...next.items] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const totals = data?.totals;
  const rated = totals ? totals.positive + totals.negative : 0;
  const helpfulRate = totals && rated > 0 ? Math.round((totals.positive / rated) * 100) : null;

  return (
    <div className="ui-card settings-card">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h3 className="type-heading">Answer feedback</h3>
          <p className="type-caption tabular">
            {!totals
              ? "What people said about Corely's answers"
              : rated === 0
                ? "No ratings yet"
                : `${helpfulRate}% helpful · ${rated.toLocaleString()} rated · ${totals.withNotes.toLocaleString()} with notes`}
          </p>
        </div>
      </div>

      <div className="settings-filterbar">
        <SegmentedControl<Filter>
          size="sm"
          label="Filter by rating"
          value={filter}
          onChange={setFilter}
          segments={[
            { value: "all", label: "All", count: rated || undefined },
            { value: "negative", label: "Not helpful", count: totals?.negative || undefined },
            { value: "positive", label: "Helpful", count: totals?.positive || undefined },
          ]}
        />
        <label className="settings-checkbox afr-notes-toggle">
          <input type="checkbox" checked={notesOnly} onChange={(e) => setNotesOnly(e.target.checked)} />
          With notes only
        </label>
      </div>

      {error ? (
        <div className="settings-card-body">
          <ErrorState title="Couldn't load answer feedback" message={error} onRetry={() => void load()} />
        </div>
      ) : loading && !data ? (
        <div className="settings-card-body settings-skeleton-list" aria-busy="true">
          <span className="sr-only">Loading answer feedback…</span>
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="ui-skeleton" style={{ height: 48, borderRadius: 8 }} />
          ))}
        </div>
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          compact
          icon={<MessageSquareText />}
          title={rated === 0 ? "No feedback yet" : "Nothing matches this filter"}
          description={
            rated === 0
              ? "When people rate an answer in Ask Corely, or leave a note on what to improve, it shows up here."
              : "Pick another rating, or include ratings without a note."
          }
        />
      ) : (
        <>
          <ul className="afr-list" aria-busy={loading || undefined}>
            {data.items.map((item) => (
              <li key={item.id} className="afr-row">
                <span className={`afr-rating afr-rating--${item.rating}`} title={item.rating === "positive" ? "Helpful" : "Not helpful"}>
                  {item.rating === "positive" ? <ThumbsUp size={14} aria-hidden="true" /> : <ThumbsDown size={14} aria-hidden="true" />}
                  <span className="sr-only">{item.rating === "positive" ? "Helpful" : "Not helpful"}</span>
                </span>
                <div className="afr-main">
                  {item.note ? <p className="afr-note">{item.note}</p> : <p className="afr-note afr-note--empty">No note</p>}
                  <p className="afr-meta">
                    <span className="afr-question" title={item.question ?? undefined}>
                      {!item.canOpen ? "Private conversation" : item.question ? `“${item.question}”` : item.title ?? "Conversation"}
                    </span>
                    <span className="afr-sep" aria-hidden="true">·</span>
                    <time dateTime={item.answeredAt}>{formatDate(item.answeredAt)}</time>
                  </p>
                </div>
                {item.canOpen && (
                  <Link
                    href={`/dashboard/ask-corely?session=${encodeURIComponent(item.sessionId)}`}
                    className="ui-btn ui-btn--ghost ui-btn--sm afr-open"
                    aria-label={`Open the conversation${item.question ? `: ${item.question}` : ""}`}
                  >
                    Open
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <div className="settings-card-body settings-card-body--tight">
            <LoadMore hasMore={data.items.length < data.total} loading={loadingMore} onLoadMore={() => void loadMore()} />
          </div>
        </>
      )}
    </div>
  );
}

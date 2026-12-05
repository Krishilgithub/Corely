"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { IngestionBars, useBoxWidth, withWeekday, type Day } from "../../components/home/HomeCharts";
import Link from "next/link";
import { SourceLogo } from "@/components/ui/source-logo";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { useSources } from "./SourcesData";
import { displayStatus, sourceTypeLabel, type DisplayStatus } from "./source-utils";
import type { StatusFilter } from "./SourcesMain";

const CIRCUMFERENCE = 2 * Math.PI * 40;

/** Donut segments, in drawing order. Uploads count with "synced" (their content is indexed). */
const SEGMENTS: { key: Exclude<StatusFilter, "all">; label: string; match: DisplayStatus[]; color: string }[] = [
  { key: "synced", label: "Synced", match: ["synced", "uploads"], color: "var(--src-ring-synced)" },
  { key: "syncing", label: "Syncing", match: ["syncing"], color: "var(--src-ring-syncing)" },
  { key: "failed", label: "Failed", match: ["error", "stalled"], color: "var(--src-ring-error)" },
  { key: "never", label: "Never synced", match: ["never"], color: "var(--src-ring-idle)" },
];

/**
 * Right rail, one panel: status overview, documents indexed per day, and the largest sources.
 * Reads the shared source list from SourcesProvider, so it does not fetch or poll
 * /api/sources itself. Each legend row links to the list filtered to that status (`statusHref`).
 */
export default function SourcesRightSidebar({ statusHref }: { statusHref: (status: StatusFilter) => string }) {
  const { sources, loaded, loading, error: sourcesError } = useSources();

  const statuses = sources.map((s) => displayStatus(s));
  const counts = SEGMENTS.map((seg) => statuses.filter((st) => seg.match.includes(st)).length);
  const total = sources.length;

  let offset = 0;
  const arcs = SEGMENTS.map((seg, i) => {
    const len = total > 0 ? (counts[i] / total) * CIRCUMFERENCE : 0;
    const arc = { ...seg, dash: `${len} ${CIRCUMFERENCE}`, offset: -offset };
    offset += len;
    return arc;
  });

  // ── Documents indexed per day (last 7 days) ───────────────────────────────
  // Refetched when the indexed total changes (a sync or upload finished), not on a timer.
  const totalIndexed = sources.reduce((sum, s) => sum + s.itemsIndexed, 0);
  const [ingestion, setIngestion] = useState<Day[] | null>(null);
  const [ingestionError, setIngestionError] = useState<string | null>(null);

  const fetchIngestion = useCallback(async () => {
    try {
      const data = await apiFetch<{ days?: Day[] }>("/api/sources/ingestion");
      setIngestion(data?.days ?? []);
      setIngestionError(null);
    } catch (err) {
      setIngestionError(errorMessage(err, "Couldn't load ingestion data."));
    }
  }, []);

  useEffect(() => {
    void fetchIngestion();
  }, [fetchIngestion, totalIndexed]);
  // Pull to refresh on phones also re-reads the chart.
  useRefreshHandler(() => fetchIngestion());

  const ingestionTotal = (ingestion ?? []).reduce((sum, d) => sum + d.documents, 0);
  const chartData = useMemo(() => withWeekday(ingestion ?? []), [ingestion]);
  const [chartRef, chartWidth] = useBoxWidth();

  const failedCount = counts[2];
  const syncingCount = counts[1];
  // Largest sources by documents indexed, like Vyapar's "Top sellers" bars.
  const largest = [...sources].filter((s) => s.itemsIndexed > 0).sort((a, b) => b.itemsIndexed - a.itemsIndexed).slice(0, 5);
  const largestMax = Math.max(1, ...largest.map((s) => s.itemsIndexed));

  return (
    <aside className="src-rail" aria-label="Sources overview">
      {/* Phones: the rail sits under the list, introduced by a small section heading. */}
      <h2 className="src-rail__title">Overview</h2>
      <div className="ui-card src-rail-card">
        {/* Status overview (donut) */}
        <section className="src-rail-section" aria-labelledby="src-rail-overview">
          <h3 id="src-rail-overview" className="src-rail-heading">Status</h3>
          <div className="src-overview-body">
            <div className="src-donut-wrap">
              <svg viewBox="0 0 100 100" className="src-donut" role="img" aria-label={`${total} sources: ${SEGMENTS.map((s, i) => `${counts[i]} ${s.label.toLowerCase()}`).join(", ")}`}>
                <circle cx="50" cy="50" r="40" fill="transparent" stroke="var(--divider)" strokeWidth="11" />
                {arcs.map((a) => (
                  <circle
                    key={a.key}
                    cx="50"
                    cy="50"
                    r="40"
                    fill="transparent"
                    stroke={a.color}
                    strokeWidth="11"
                    strokeDasharray={a.dash}
                    strokeDashoffset={a.offset}
                    className="src-donut__arc"
                  />
                ))}
              </svg>
              <div className="src-donut-text" aria-hidden="true">
                <div className="type-metric">{loaded ? total : "—"}</div>
                <div className="type-caption">Total</div>
              </div>
            </div>

            <ul className="src-legend">
              {SEGMENTS.map((s, i) => (
                <li key={s.key}>
                  <Link href={statusHref(s.key)} className="src-legend-item src-legend-link">
                    <span className="src-legend-dot" style={{ background: s.color }} aria-hidden="true" />
                    <span className="src-legend-label">{s.label}</span>
                    <strong>{loaded ? counts[i] : "—"}</strong>
                    <span className="sr-only"> sources: show them in the list</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Documents indexed per day */}
        <section className="src-rail-section" aria-labelledby="src-rail-ingestion">
          <div className="src-rail-head">
            <h3 id="src-rail-ingestion" className="src-rail-heading">Documents indexed</h3>
            <span className="type-caption">Last 7 days</span>
          </div>
          {ingestionError ? (
            <ErrorState compact title="Couldn't load ingestion" message={ingestionError} onRetry={() => void fetchIngestion()} />
          ) : (
            <>
              <div className="src-chart-value">
                <span className="type-metric">{ingestion ? ingestionTotal.toLocaleString() : "—"}</span>
                <span className="type-caption">documents</span>
                {(syncingCount > 0 || failedCount > 0) && (
                  <span className={`src-kpi__hint src-kpi__hint--${failedCount > 0 ? "error" : "warning"}`}>
                    <span className="ui-dot" aria-hidden="true" />
                    {failedCount > 0 ? `${failedCount} failing` : `${syncingCount} syncing`}
                  </span>
                )}
              </div>
              <div className="src-chart" ref={chartRef}>
                {ingestion === null || chartWidth === 0 ? (
                  <div className="ui-skeleton src-chart-skel" />
                ) : (
                  <IngestionBars data={chartData} width={chartWidth} height={150} />
                )}
              </div>
            </>
          )}
        </section>

        {/* Largest sources */}
        <section className="src-rail-section" aria-labelledby="src-rail-largest">
          <div className="src-rail-head">
            <h3 id="src-rail-largest" className="src-rail-heading">Largest sources</h3>
            <span className="type-caption">Documents</span>
          </div>
          {!loaded && loading ? (
            <div className="ui-skeleton src-rail-skel" role="status" aria-label="Loading sources" />
          ) : !loaded && sourcesError ? (
            <p className="type-caption src-recent-empty">Couldn&apos;t load sources.</p>
          ) : largest.length === 0 ? (
            <p className="type-caption src-recent-empty">Nothing indexed yet. Sync a source to see it here.</p>
          ) : (
            <ul className="src-top-list">
              {largest.map((source) => (
                <li key={source.id} className="src-top-item">
                  <SourceLogo type={source.type} size={16} tileSize={28} />
                  <div className="src-top-main">
                    <div className="src-top-line">
                      <span className="src-recent-name" title={source.name}>{source.name}</span>
                      <strong>{source.itemsIndexed.toLocaleString()}</strong>
                    </div>
                    <div className="src-top-bar" aria-hidden="true">
                      <span style={{ width: `${(source.itemsIndexed / largestMax) * 100}%` }} />
                    </div>
                    <span className="sr-only">{sourceTypeLabel(source.type)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}

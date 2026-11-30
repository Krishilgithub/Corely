"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { useSources } from "./SourcesData";
import { DISPLAY_STATUS, displayStatus, sourceTypeLabel, type DisplayStatus } from "./source-utils";
import type { StatusFilter } from "./SourcesMain";

/** Documents indexed on one day (UTC), from GET /api/sources/ingestion. */
interface IngestionDay {
  date: string; // YYYY-MM-DD
  documents: number;
}

/** Short weekday name for a YYYY-MM-DD date, e.g. "Mon". */
function weekdayLabel(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString([], { weekday: "short", timeZone: "UTC" });
}

const CIRCUMFERENCE = 2 * Math.PI * 40;

/** Donut segments, in drawing order. Uploads count with "synced" (their content is indexed). */
const SEGMENTS: { key: Exclude<StatusFilter, "all">; label: string; match: DisplayStatus[]; color: string }[] = [
  { key: "synced", label: "Synced", match: ["synced", "uploads"], color: "var(--src-ring-synced)" },
  { key: "syncing", label: "Syncing", match: ["syncing"], color: "var(--src-ring-syncing)" },
  { key: "failed", label: "Failed", match: ["error", "stalled"], color: "var(--src-ring-error)" },
  { key: "never", label: "Never synced", match: ["never"], color: "var(--src-ring-idle)" },
];

/**
 * Right rail: status overview, documents indexed per day, recently added sources.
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
  const [ingestion, setIngestion] = useState<IngestionDay[] | null>(null);
  const [ingestionError, setIngestionError] = useState<string | null>(null);

  const fetchIngestion = useCallback(async () => {
    try {
      const data = await apiFetch<{ days?: IngestionDay[] }>("/api/sources/ingestion");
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
  const ingestionMax = Math.max(1, ...(ingestion ?? []).map((d) => d.documents));

  const chartPath = useMemo(() => {
    const days = ingestion ?? [];
    if (days.length < 2) return "M 0,90 L 250,90";
    // Plot area runs from y=90 (0 documents) up to y=10 (the busiest day).
    return days
      .map((d, i) => {
        const x = (i / (days.length - 1)) * 250;
        const y = 90 - (d.documents / ingestionMax) * 80;
        return `${i === 0 ? "M" : "L"} ${x},${y}`;
      })
      .join(" ");
  }, [ingestion, ingestionMax]);
  const areaPath = `${chartPath} L 250,100 L 0,100 Z`;

  const failedCount = counts[2];
  const syncingCount = counts[1];
  const recent = [...sources].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return (
    <aside className="src-rail" aria-label="Sources overview">
      {/* Phones: the rail sits under the list, introduced by a small section heading. */}
      <h2 className="src-rail__title">Overview</h2>
      {/* Status overview (donut) */}
      <section className="ui-card src-rail-card" aria-labelledby="src-rail-overview">
        <div className="ui-card-header">
          <h2 id="src-rail-overview" className="type-heading">
            Source overview
          </h2>
        </div>
        <div className="ui-card-body src-overview-body">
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
                  <strong>{loaded ? counts[i] : "—"}</strong> {s.label}
                  <span className="sr-only"> sources: show them in the list</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Data ingestion (line chart) */}
      <section className="ui-card src-rail-card" aria-labelledby="src-rail-ingestion">
        <div className="ui-card-header">
          <h2 id="src-rail-ingestion" className="type-heading">
            Data ingestion <span className="type-caption">(last 7 days)</span>
          </h2>
        </div>
        <div className="ui-card-body">
          {ingestionError ? (
            <ErrorState compact title="Couldn't load ingestion" message={ingestionError} onRetry={() => void fetchIngestion()} />
          ) : (
            <>
              <div className="src-chart-head">
                <div className="src-chart-value">
                  <span className="type-metric">{ingestion ? ingestionTotal.toLocaleString() : "—"}</span>
                  <span className="type-caption">documents</span>
                </div>
                <div className="type-caption">Indexed per day (UTC), by each document&apos;s latest index time</div>
                {(syncingCount > 0 || failedCount > 0) && (
                  <div className={`src-kpi__hint src-kpi__hint--${failedCount > 0 ? "error" : "warning"}`}>
                    <span className="ui-dot" aria-hidden="true" />
                    {failedCount > 0
                      ? `${failedCount} source${failedCount !== 1 ? "s" : ""} need${failedCount === 1 ? "s" : ""} attention`
                      : `${syncingCount} syncing now`}
                  </div>
                )}
              </div>

              <div className="src-chart">
                <div className="src-chart__y" aria-hidden="true">
                  <span style={{ top: "10%" }}>{ingestionMax.toLocaleString()}</span>
                  <span style={{ top: "90%" }}>0</span>
                </div>
                <svg
                  className="src-chart__plot"
                  viewBox="0 0 250 100"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={
                    ingestion
                      ? `Documents indexed per day: ${ingestion.map((d) => `${weekdayLabel(d.date)} ${d.documents}`).join(", ")}`
                      : "Loading documents indexed per day"
                  }
                >
                  {[10, 36.67, 63.33, 90].map((y) => (
                    <line key={y} x1="0" x2="250" y1={y} y2={y} stroke="var(--divider)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                  ))}
                  <path d={areaPath} fill="var(--accent-wash)" stroke="none" />
                  <path
                    d={chartPath}
                    fill="none"
                    stroke="var(--accent-fill)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                <div className="src-chart__x" aria-hidden="true">
                  {/* Every second day, so the 4 labels line up with points 1, 3, 5 and 7 */}
                  {(ingestion ?? []).filter((_, i) => i % 2 === 0).map((d) => (
                    <span key={d.date}>{weekdayLabel(d.date)}</span>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Recently added */}
      <section className="ui-card src-rail-card" aria-labelledby="src-rail-recent">
        <div className="ui-card-header">
          <h2 id="src-rail-recent" className="type-heading">
            Recently added
          </h2>
        </div>
        <div className="ui-card-body">
          {!loaded && loading ? (
            <p className="type-caption src-recent-empty">Loading recently added…</p>
          ) : !loaded && sourcesError ? (
            <p className="type-caption src-recent-empty">Couldn&apos;t load sources.</p>
          ) : recent.length === 0 ? (
            <p className="type-caption src-recent-empty">No sources connected.</p>
          ) : (
            <ul className="src-recent-list" data-lenis-prevent onWheel={(e) => e.stopPropagation()}>
              {recent.map((source) => {
                const meta = DISPLAY_STATUS[displayStatus(source)];
                return (
                  <li key={source.id} className="src-recent-item">
                    <div className="src-recent-left">
                      <SourceLogo type={source.type} size={18} tileSize={32} />
                      <div className="src-recent-text">
                        <div className="src-recent-name" title={source.name}>
                          {source.name}
                        </div>
                        <div className="type-caption src-recent-type">{sourceTypeLabel(source.type)}</div>
                      </div>
                    </div>
                    <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </aside>
  );
}

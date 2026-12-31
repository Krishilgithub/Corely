"use client";

import Link from "next/link";
import { ArrowRight, Database, Sparkles } from "lucide-react";
import { MemoryStats, SourceChartData } from "../types";
import { CATEGORY_ORDER, categoryMeta } from "./categories";
import { MemorySnapshots } from "./MemorySnapshots";

interface MemoryRightSidebarProps {
  stats: MemoryStats | null;
  sourceChartData: SourceChartData[];
  canWrite: boolean;
}

// Width of a category bar as a share of all memory items.
const share = (count: number, total: number) => `${total > 0 ? (count / total) * 100 : 0}%`;

export function MemoryRightSidebar({ stats, sourceChartData, canWrite }: MemoryRightSidebarProps) {
  const total = stats?.total ?? 0;
  const insights = stats?.byCategory.insight ?? 0;
  const categories = CATEGORY_ORDER.filter((c) => (stats?.byCategory[c] ?? 0) > 0 || ["decision", "discussion", "knowledge", "insight"].includes(c));

  return (
    <div className="mem-right-column">
      <div className="ui-card mem-panel">
        <section className="mem-panel-section" aria-labelledby="mem-cat-title">
          <h3 id="mem-cat-title" className="mem-panel-heading">By category</h3>
          <div className="mem-category-list">
            {categories.map((c) => {
              const meta = categoryMeta(c);
              const count = stats?.byCategory[c] ?? 0;
              return (
                <div key={c} className="mem-category-item">
                  <div className="mem-category-row-top">
                    <div className="mem-category-name-wrapper">
                      {meta.icon}
                      <span>{meta.plural}</span>
                    </div>
                    <span className="mem-category-value">{count.toLocaleString()}</span>
                  </div>
                  <div className="mem-category-bar-bg" aria-hidden="true">
                    <div className="mem-category-bar-fill" style={{ width: share(count, total) }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="mem-panel-section" aria-labelledby="mem-origin-title">
          <h3 id="mem-origin-title" className="mem-panel-heading">Where it comes from</h3>
          <div className="mem-donut-wrap">
            <div className="mem-donut" aria-hidden="true">
              <svg viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="40" fill="transparent" stroke="var(--surface-secondary)" strokeWidth="11" />
                {sourceChartData.map((s) => (
                  <circle
                    key={s.name}
                    className="mem-donut-slice"
                    cx="50"
                    cy="50"
                    r="40"
                    fill="transparent"
                    stroke={s.color}
                    strokeWidth="11"
                    strokeDasharray={s.dash}
                    strokeDashoffset={s.offset}
                  />
                ))}
              </svg>
              <div className="mem-donut-center">
                <span className="type-metric">{total.toLocaleString()}</span>
                <span className="type-caption">Entries</span>
              </div>
            </div>

            {sourceChartData.length > 0 ? (
              <ul className="mem-legend" aria-label="Memory entries by origin">
                {sourceChartData.map((s) => (
                  <li key={s.name} className="mem-legend-item">
                    <span className="mem-legend-dot" style={{ background: s.color }} />
                    <span className="mem-legend-name">{s.name}</span>
                    <span className="mem-legend-count">{s.count.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="type-caption">Nothing saved yet.</p>
            )}
          </div>
        </section>

        <MemorySnapshots canWrite={canWrite} />

        {/* Related pages: synced documents live in Sources, and Insights lists what Noviant flagged. */}
        <nav className="mem-panel-section mem-panel-links" aria-label="Related pages">
          <Link href="/dashboard/sources" className="mem-panel-link">
            <Database size={16} aria-hidden="true" />
            <span>
              <strong>Looking for synced documents?</strong>
              <span className="type-caption">They are listed under Sources, not in memory.</span>
            </span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
          <Link href="/dashboard/insights" className="mem-panel-link">
            <Sparkles size={16} aria-hidden="true" />
            <span>
              <strong>Insights</strong>
              <span className="type-caption">
                {insights > 0
                  ? `${insights.toLocaleString()} saved here. See the blockers and risks Noviant found.`
                  : "Blockers, risks and stale knowledge Noviant found."}
              </span>
            </span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </nav>
      </div>
    </div>
  );
}

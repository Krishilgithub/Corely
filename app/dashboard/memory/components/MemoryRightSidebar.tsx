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
      {/* Where synced documents went: they are not memory. */}
      <div className="ui-card mem-sidebar-card">
        <div className="mem-insights-banner">
          <div className="mem-insights-banner-header">
            <Database size={16} />
            <span className="mem-insights-banner-title">Looking for synced documents?</span>
          </div>
          <p className="mem-insights-banner-desc">
            Memory holds the decisions, facts and notes your team saved, and what Corely pulled out of your documents.
            The documents themselves are listed under Sources.
          </p>
          <Link href="/dashboard/sources" className="ui-btn ui-btn--secondary ui-btn--sm">
            Open Sources <ArrowRight />
          </Link>
        </div>
      </div>

      <div className="ui-card mem-sidebar-card">
        <div className="mem-sidebar-card-header">
          <h3 className="type-heading">Memory by category</h3>
        </div>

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
      </div>

      <MemorySnapshots canWrite={canWrite} />

      <div className="ui-card mem-sidebar-card">
        <div className="mem-sidebar-card-header">
          <h3 className="type-heading">Where memory comes from</h3>
        </div>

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
                  <span className="mem-legend-count">{s.count.toLocaleString()}</span>
                  <span className="mem-legend-name">{s.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="type-caption">Nothing saved yet.</p>
          )}
        </div>
      </div>

      <div className="ui-card mem-sidebar-card">
        <div className="mem-insights-banner">
          <div className="mem-insights-banner-header">
            <Sparkles size={16} />
            <span className="mem-insights-banner-title">Insights</span>
          </div>
          <p className="mem-insights-banner-desc">
            {insights > 0
              ? `${insights.toLocaleString()} insight ${insights === 1 ? "entry is" : "entries are"} saved in memory. Insights also lists the blockers, risks and stale knowledge Corely found.`
              : "Open Insights for the blockers, risks and stale knowledge Corely found in your synced data."}
          </p>
          <Link href="/dashboard/insights" className="ui-btn ui-btn--secondary ui-btn--sm">
            See insights <ArrowRight />
          </Link>
        </div>
      </div>
    </div>
  );
}

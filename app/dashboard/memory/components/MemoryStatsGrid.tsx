"use client";

import { Brain, CheckCircle2, CalendarPlus, FileSearch } from "lucide-react";
import { StatTile } from "@/components/ui/stat-tile";
import { MemoryStats } from "../types";

export type MemoryStatLinks = { total?: string; decisions?: string; addedThisMonth?: string; extracted?: string };

/**
 * Real counts across the whole workspace memory, whatever the current filter. Each tile with a link
 * opens the list filtered to what it counts.
 */
export function MemoryStatsGrid({ stats, loading, links = {} }: { stats: MemoryStats | null; loading: boolean; links?: MemoryStatLinks }) {
  // Count up once the numbers are known; a dash when the stats couldn't load.
  const value = (n: number | undefined) => (n === undefined ? "–" : n);
  return (
    <div className="mem-stats-grid">
      <StatTile
        well="accent"
        icon={<Brain />}
        label="Memory items"
        value={value(stats?.total)}
        note="Visible to you"
        href={links.total}
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<CheckCircle2 />}
        label="Decisions in force"
        value={value(stats ? stats.byCategory.decision ?? 0 : undefined)}
        note="Used in answers"
        href={links.decisions}
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<CalendarPlus />}
        label="Added this month"
        value={value(stats?.addedThisMonth)}
        note={`Since ${new Date().toLocaleDateString([], { month: "short" })} 1`}
        href={links.addedThisMonth}
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<FileSearch />}
        label="From documents"
        value={value(stats?.extracted)}
        note="Found by Noviant"
        href={links.extracted}
        loading={loading}
      />
    </div>
  );
}

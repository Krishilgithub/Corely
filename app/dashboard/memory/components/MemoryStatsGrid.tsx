"use client";

import { Brain, CheckCircle2, CalendarPlus, FileSearch } from "lucide-react";
import { StatTile } from "@/components/ui/stat-tile";
import { MemoryStats } from "../types";

/** Real counts across the whole workspace memory, whatever the current filter. */
export function MemoryStatsGrid({ stats, loading }: { stats: MemoryStats | null; loading: boolean }) {
  // Count up once the numbers are known; a dash when the stats couldn't load.
  const value = (n: number | undefined) => (n === undefined ? "–" : n);
  return (
    <div className="mem-stats-grid">
      <StatTile
        well="accent"
        icon={<Brain />}
        label="Memory items"
        value={value(stats?.total)}
        note="In force, visible to you"
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<CheckCircle2 />}
        label="Decisions in force"
        value={value(stats ? stats.byCategory.decision ?? 0 : undefined)}
        note="Ask Corely answers with these"
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<CalendarPlus />}
        label="Added this month"
        value={value(stats?.addedThisMonth)}
        note="This calendar month"
        loading={loading}
      />
      <StatTile
        well="neutral"
        icon={<FileSearch />}
        label="Extracted from documents"
        value={value(stats?.extracted)}
        note="Pulled out by Corely"
        loading={loading}
      />
    </div>
  );
}

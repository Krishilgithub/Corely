"use client";

import { Brain, CheckCircle2, CalendarPlus, FileSearch } from "lucide-react";
import { KpiTile } from "@/components/ui/kpi-tile";
import { MemoryStats } from "../types";

/** Real counts across the whole workspace memory, whatever the current filter. */
export function MemoryStatsGrid({ stats, loading }: { stats: MemoryStats | null; loading: boolean }) {
  const show = (n: number | undefined) => (loading || n === undefined ? "–" : n.toLocaleString());
  return (
    <div className="mem-stats-grid">
      <KpiTile tone="accent" icon={<Brain />} value={show(stats?.total)} label="Memory items" />
      <KpiTile icon={<CheckCircle2 />} value={show(stats?.byCategory.decision ?? (stats ? 0 : undefined))} label="Decisions captured" />
      <KpiTile icon={<CalendarPlus />} value={show(stats?.addedThisMonth)} label="Added this month" />
      <KpiTile icon={<FileSearch />} value={show(stats?.extracted)} label="Extracted from project documents" />
    </div>
  );
}

"use client";

import { FileText, FilePlus, MessageSquare, Plug, ChevronRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { AnimatedNumber } from "@/components/ui/animated-number";

interface StatsData {
  documentsIndexed: number;
  documentsInRange: number;
  sourcesConnected: number;
  sourcesWithErrors: number;
  questionsInRange: number;
  chatsInRange: number;
}

interface Tile {
  icon: LucideIcon;
  value: number;
  label: string;
  // Plain sub-label: the real time window or a real status. Never a made-up trend.
  caption: string;
  captionTone?: "error";
  href: string;
}

// Home KPI tiles. Every number is a real count from dashboard-data.ts.
// dateWindow says which window the date filter applies, e.g. "Last 7 days".
export default function StatsCards({ data, dateWindow }: { data: StatsData; dateWindow: string }) {
  const tiles: Tile[] = [
    {
      icon: FileText,
      value: data.documentsIndexed,
      label: "Indexed documents",
      caption: "All time",
      href: "/dashboard/sources",
    },
    {
      icon: FilePlus,
      value: data.documentsInRange,
      label: "Documents indexed",
      caption: dateWindow,
      href: "/dashboard/sources",
    },
    {
      icon: MessageSquare,
      value: data.questionsInRange,
      label: "Questions asked",
      caption: `${dateWindow} · ${data.chatsInRange} chat${data.chatsInRange === 1 ? "" : "s"} started`,
      href: "/dashboard/ask-corely",
    },
    {
      icon: Plug,
      value: data.sourcesConnected,
      label: "Connected sources",
      caption: data.sourcesWithErrors > 0 ? `${data.sourcesWithErrors} with sync errors` : "No sync errors",
      captionTone: data.sourcesWithErrors > 0 ? "error" : undefined,
      href: "/dashboard/sources",
    },
  ];

  return (
    <div className="db-stats-grid">
      {tiles.map((t) => (
        <Link href={t.href} key={t.label} className="ui-kpi db-stat-card">
          <div className="db-stat-top">
            <span className="ui-icon-well" aria-hidden="true">
              <t.icon strokeWidth={2} />
            </span>
            <ChevronRight size={16} className="db-stat-chevron" aria-hidden="true" />
          </div>
          <div className="db-stat-bottom">
            <span className="type-metric">
              <AnimatedNumber value={t.value} />
            </span>
            <span className="db-stat-label">{t.label}</span>
            <span className="type-caption db-stat-caption" data-tone={t.captionTone}>
              {t.caption}
            </span>
          </div>
        </Link>
      ))}
    </div>
  );
}

"use client";

import { FileText, FilePlus, MessageSquare, Plug } from "lucide-react";
import { StatTile, type StatTone } from "@/components/ui/stat-tile";

interface StatsData {
  documentsIndexed: number;
  documentsInRange: number;
  sourcesConnected: number;
  sourcesWithErrors: number;
  questionsInRange: number;
  chatsInRange: number;
}

interface Tile {
  icon: React.ReactNode;
  value: number;
  label: string;
  // Plain sub-label: the real time window or a real status. Never a made-up trend.
  note: string;
  noteTone?: StatTone;
  href: string;
}

// Home KPI tiles. Every number is a real count from dashboard-data.ts.
// dateWindow says which window the date filter applies, e.g. "Last 7 days".
export default function StatsCards({ data, dateWindow }: { data: StatsData; dateWindow: string }) {
  const tiles: Tile[] = [
    {
      icon: <FileText strokeWidth={2} />,
      value: data.documentsIndexed,
      label: "Indexed documents",
      note: "All time",
      href: "/dashboard/sources",
    },
    {
      icon: <FilePlus strokeWidth={2} />,
      value: data.documentsInRange,
      label: "Documents indexed",
      note: dateWindow,
      href: "/dashboard/sources",
    },
    {
      icon: <MessageSquare strokeWidth={2} />,
      value: data.questionsInRange,
      label: "Questions asked",
      note: `${dateWindow} · ${data.chatsInRange} chat${data.chatsInRange === 1 ? "" : "s"} started`,
      href: "/dashboard/ask-corely",
    },
    {
      icon: <Plug strokeWidth={2} />,
      value: data.sourcesConnected,
      label: "Connected sources",
      note: data.sourcesWithErrors > 0 ? `${data.sourcesWithErrors} with sync errors` : "No sync errors",
      noteTone: data.sourcesWithErrors > 0 ? "error" : "success",
      href: "/dashboard/sources",
    },
  ];

  return (
    <div className="db-stats-grid">
      {tiles.map(t => (
        <StatTile
          key={t.label}
          icon={t.icon}
          label={t.label}
          value={t.value}
          note={t.note}
          noteTone={t.noteTone}
          href={t.href}
        />
      ))}
    </div>
  );
}

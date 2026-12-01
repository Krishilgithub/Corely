"use client";

import { Brain, FileText, MessageSquare, Plug, ShieldCheck } from "lucide-react";
import { StatTile, type StatTone } from "@/components/ui/stat-tile";
import type { WellTone } from "@/components/ui/kpi-tile";
import ShinyText from "@/components/ui/reactbits/ShinyText";
import { useThemeColors } from "@/components/ui/reactbits/use-theme-colors";
import { usePendingApprovals } from "../approvals/use-pending-approvals";

interface StatsData {
  documentsIndexed: number;
  documentsInRange: number;
  sourcesConnected: number;
  sourcesWithErrors: number;
  questionsInRange: number;
  chatsInRange: number;
  memories: number;
}

interface Tile {
  icon: React.ReactNode;
  well: WellTone;
  value: number;
  label: string;
  // One short factual note: the real time window or a real status. Never a made-up trend.
  note: React.ReactNode;
  noteTone?: StatTone;
  href: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Home KPI tiles (Vyapar-style row of five). Every number is a real count from dashboard-data.ts.
// windowShort is the date filter's window in a few words, e.g. "today" or "this week".
export default function StatsCards({ data, windowShort }: { data: StatsData; windowShort: string }) {
  const pending = usePendingApprovals();
  const warn = useThemeColors({ base: "--warning", shine: "--text-primary" }, { base: "#A16207", shine: "#171717" });
  const tiles: Tile[] = [
    {
      icon: <FileText strokeWidth={1.9} />,
      well: "accent",
      value: data.documentsIndexed,
      label: "Documents indexed",
      note: `+${data.documentsInRange.toLocaleString()} ${windowShort}`,
      noteTone: data.documentsInRange > 0 ? "success" : "neutral",
      href: "/dashboard/sources",
    },
    {
      icon: <MessageSquare strokeWidth={1.9} />,
      well: "accent",
      value: data.questionsInRange,
      label: `Questions ${windowShort}`,
      note: plural(data.chatsInRange, "chat"),
      href: "/dashboard/ask-corely",
    },
    {
      icon: <Plug strokeWidth={1.9} />,
      well: data.sourcesWithErrors > 0 ? "warning" : "success",
      value: data.sourcesConnected,
      label: "Connected sources",
      note: data.sourcesWithErrors > 0 ? `${data.sourcesWithErrors} failing` : "All healthy",
      noteTone: data.sourcesWithErrors > 0 ? "error" : "success",
      href: "/dashboard/sources",
    },
    {
      icon: <Brain strokeWidth={1.9} />,
      well: "neutral",
      value: data.memories,
      label: "Memories",
      note: "Visible to you",
      href: "/dashboard/memory",
    },
    {
      icon: <ShieldCheck strokeWidth={1.9} />,
      well: pending > 0 ? "warning" : "neutral",
      value: pending,
      label: "Waiting approval",
      // A slow shine on "Needs you" draws the eye without a badge (React Bits ShinyText).
      note: pending > 0 ? <ShinyText text="Needs you" color={warn.base} shineColor={warn.shine} speed={2.4} delay={3} /> : "All clear",
      noteTone: pending > 0 ? "warning" : "success",
      href: "/dashboard/approvals",
    },
  ];

  return (
    <div className="db-stats-grid db-stats-grid--5">
      {tiles.map((t) => (
        <StatTile
          key={t.href + t.label}
          icon={t.icon}
          well={t.well}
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

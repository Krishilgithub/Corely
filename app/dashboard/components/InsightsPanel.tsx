"use client";

import {
  ChevronRight,
  ArrowRight,
  TrendingUp,
  Users,
  UserPlus,
  CheckCircle2,
  RefreshCw,
  Database,
  AlertTriangle,
  Clock,
  FileText,
  Activity,
  MessageSquare,
  ThumbsDown,
  SearchX,
  Plug,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { SourceLogo } from "@/components/ui/source-logo";
import type { HomeInsight } from "../dashboard-data";
import { formatTimeAgo } from "./time-ago";
import PanelEmpty from "./home/PanelEmpty";

// Icon names come from lib/insights-generator.ts. All tiles are neutral.
export const SIGNAL_ICONS: Record<string, LucideIcon> = {
  TrendingUp,
  Users,
  UserPlus,
  Database,
  AlertTriangle,
  Clock,
  RefreshCw,
  CheckCircle2,
  FileText,
  Activity,
  MessageSquare,
  ThumbsDown,
  SearchX,
  Plug,
};

// Badge colour for a priority word, any letter case.
export function priorityTone(priority?: string): StatusTone {
  const p = (priority || "").toLowerCase();
  if (p === "critical" || p === "high") return "error";
  if (p === "medium") return "warning";
  return "neutral";
}

// Top workspace signals: rule-based checks on sources, documents, questions
// and members. Each row opens the page where the user can act on it.
export default function InsightsPanel({ data, total }: { data: HomeInsight[]; total: number }) {
  return (
    <section className="db-panel" aria-labelledby="db-signals-title">
      <div className="db-panel-header">
        <h2 id="db-signals-title" className="db-panel-title type-heading">
          <ShieldCheck aria-hidden="true" />
          Workspace signals
        </h2>
        <Link href="/dashboard/insights?view=health" className="db-panel-link">
          {total > data.length ? `View all ${total}` : "View all"}
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>

      <div className="db-panel-body db-panel-body--flush">
        {data.length === 0 ? (
          <PanelEmpty icon={CheckCircle2} tone="success" title="Nothing needs attention" hint="Checks run each time you open Home." />
        ) : (
          <ul className="db-feed-list">
            {data.map((ins) => {
              const Icon = SIGNAL_ICONS[ins.iconType] || Activity;
              return (
                <li key={ins.id}>
                  <Link href={ins.href} className="db-insight-card db-row-link hm-signal" data-tone={priorityTone(ins.priority)}>
                    {ins.sourceType ? (
                      <SourceLogo type={ins.sourceType} size={18} tileSize={32} />
                    ) : (
                      <span className="db-insight-icon db-row-icon" aria-hidden="true">
                        <Icon strokeWidth={2} />
                      </span>
                    )}
                    <span className="db-insight-body">
                      <span className="db-insight-title">{ins.title}</span>
                      <span className="db-insight-desc">{ins.description}</span>
                      <span className="db-insight-meta type-caption">
                        <StatusBadge tone={priorityTone(ins.priority)}>{ins.priority}</StatusBadge>
                        {ins.createdAt && <span>{formatTimeAgo(ins.createdAt)}</span>}
                        <span className="db-insight-action">
                          {ins.actionLabel}
                          <ArrowRight aria-hidden="true" />
                        </span>
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

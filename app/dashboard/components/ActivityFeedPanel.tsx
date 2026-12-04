"use client";

import {
  Activity,
  Bell,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Cpu,
  UserPlus,
  Database,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { SourceLogo } from "@/components/ui/source-logo";
import type { ActivityItem } from "../dashboard-data";
import { formatTimeAgo } from "./time-ago";
import PanelEmpty from "./home/PanelEmpty";

// Icon names come from Notification.iconType (see lib/notifications.ts) and dashboard-data.ts.
const iconMap: Record<string, LucideIcon> = {
  Bell,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Cpu,
  UserPlus,
  Database,
};

// Real recent events, built on the server from notifications, indexed documents and new members.
export default function ActivityFeedPanel({ data }: { data?: ActivityItem[] }) {
  const items = data || [];

  return (
    <section className="db-panel" aria-labelledby="db-activity-title">
      {/* Header */}
      <div className="db-panel-header">
        <h2 id="db-activity-title" className="db-panel-title type-heading">
          <Activity aria-hidden="true" />
          Recent activity
        </h2>
      </div>

      {/* Feed Body: one row per event, split by hairline dividers */}
      <div className="db-panel-body db-panel-body--flush">
        {items.length === 0 ? (
          <PanelEmpty icon={Activity} title="No activity yet" hint="Syncs, new members and notices show up here." />
        ) : (
          <ul className="db-feed-list">
            {items.map((activity) => {
              const Icon = activity.iconType ? iconMap[activity.iconType] || Bell : Bell;
              return (
                <li key={activity.id}>
                <Link href={activity.href} className="db-feed-row db-row-link">
                  {activity.source ? (
                    <SourceLogo type={activity.source} size={18} tileSize={32} />
                  ) : (
                    <span className="db-row-icon" data-type={activity.iconType ?? undefined} aria-hidden="true">
                      <Icon strokeWidth={2} />
                    </span>
                  )}
                  <span className="db-feed-main">
                    <span className="db-feed-top">
                      <span className="db-feed-title">{activity.title}</span>
                      <span className="db-feed-time type-caption">{formatTimeAgo(activity.time)}</span>
                    </span>
                    <span className="db-feed-desc">{activity.desc}</span>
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

"use client";

import Link from "next/link";
import { ChevronRight, Plug } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import type { HomeSource } from "../../dashboard-data";
import { formatTimeAgo } from "../time-ago";
import PanelEmpty from "./PanelEmpty";

const MAX_ROWS = 5;

// Plain status words for the badge. Syncs are manual, so a source that has
// never synced says so instead of looking healthy.
function statusOf(s: HomeSource): { label: string; tone: StatusTone } {
  if (s.status === "error") return { label: "Sync failed", tone: "error" };
  if (s.status === "syncing") return { label: "Syncing", tone: "warning" };
  if (!s.lastSyncedAt) return { label: "Not synced yet", tone: "neutral" };
  return { label: "Synced", tone: "success" };
}

// Connected sources with their real status and last sync. Rows open Sources.
export default function SourcesPanel({ data }: { data: HomeSource[] }) {
  const sorted = [...data].sort((a, b) => {
    // Problems first, then the most recently synced.
    const rank = (s: HomeSource) => (s.status === "error" ? 0 : !s.lastSyncedAt ? 1 : 2);
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return (b.lastSyncedAt ? Date.parse(b.lastSyncedAt) : 0) - (a.lastSyncedAt ? Date.parse(a.lastSyncedAt) : 0);
  });
  const rows = sorted.slice(0, MAX_ROWS);
  const hidden = sorted.length - rows.length;
  const failing = data.filter((s) => s.status === "error").length;

  return (
    <section className="db-panel hm-span-full" aria-labelledby="db-sources-title">
      <div className="db-panel-header">
        <h2 id="db-sources-title" className="db-panel-title type-heading">
          <Plug aria-hidden="true" />
          Sources
          {failing > 0 && <StatusBadge tone="error">{failing} failing</StatusBadge>}
        </h2>
        <Link href="/dashboard/sources" className="db-panel-link">
          Manage sources
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>

      <div className="db-panel-body db-panel-body--flush">
        {rows.length === 0 ? (
          <PanelEmpty icon={Plug} title="No sources connected" hint="Connect a tool in Sources to start indexing." />
        ) : (
          <ul className="db-feed-list hm-source-list">
            {rows.map((s) => {
              const st = statusOf(s);
              return (
                <li key={s.id}>
                  <Link href="/dashboard/sources" className="db-feed-row db-row-link db-source-row">
                    <SourceLogo type={s.type} size={18} tileSize={32} />
                    <span className="db-feed-main">
                      <span className="db-feed-top">
                        <span className="db-feed-title">{s.name}</span>
                        <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                      </span>
                      <span className="db-feed-desc">
                        {s.lastSyncedAt ? `Last synced ${formatTimeAgo(s.lastSyncedAt)}` : "Press Sync now in Sources to index it"}
                        {" · "}
                        {s.itemsIndexed.toLocaleString()} item{s.itemsIndexed === 1 ? "" : "s"} indexed
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {hidden > 0 && (
        <Link href="/dashboard/sources" className="db-panel-more db-row-link">
          {hidden} more source{hidden === 1 ? "" : "s"}
          <ChevronRight aria-hidden="true" />
        </Link>
      )}
    </section>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, ChevronRight, Plug } from "lucide-react";
import { SourceLogo } from "@/components/ui/source-logo";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { apiFetch } from "@/lib/client-api";
import type { HomeSource } from "../../dashboard-data";
import PlanUsageMeter from "./PlanUsageMeter";
import { formatTimeAgo } from "../time-ago";
import PanelEmpty from "./PanelEmpty";

export type Day = { date: string; documents: number };

/** Measures its box so recharts gets real pixel sizes (no ResponsiveContainer warnings on first paint). */
export function useBoxWidth() {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w] as const;
}

/** Bars of documents indexed per day. Shared by the Home chart and the Sources overview. */
export function IngestionBars({ data, width, height }: { data: (Day & { label: string })[]; width: number; height: number }) {
  const fillId = `ingest-bar-${useId().replace(/:/g, "")}`;
  return (
    <BarChart width={width} height={height} data={data} margin={{ top: 8, right: 4, left: -12, bottom: 0 }}>
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: "var(--accent-fill)", stopOpacity: 0.9 }} />
          <stop offset="100%" style={{ stopColor: "var(--accent-fill)", stopOpacity: 0.55 }} />
        </linearGradient>
      </defs>
      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--hairline)" />
      <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} tick={{ fill: "var(--text-tertiary)" }} />
      <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} fontSize={12} tick={{ fill: "var(--text-tertiary)" }} />
      <Tooltip
        cursor={{ fill: "var(--surface-hover)", radius: 6 }}
        contentStyle={{ background: "var(--surface-raised, var(--surface))", border: "1px solid var(--hairline)", borderRadius: 10, fontSize: 12 }}
        labelStyle={{ color: "var(--text-secondary)" }}
        itemStyle={{ color: "var(--text-primary)" }}
        formatter={(v) => [`${v} documents`, ""]}
        separator=""
      />
      <Bar dataKey="documents" fill={`url(#${fillId})`} radius={[4, 4, 0, 0]} maxBarSize={24} />
    </BarChart>
  );
}

/** Adds a short weekday label ("Mon") to each UTC day. */
export const withWeekday = (days: Day[]) =>
  days.map((d) => ({ ...d, label: new Date(d.date + "T00:00:00Z").toLocaleDateString([], { weekday: "short", timeZone: "UTC" }) }));

/**
 * "Documents indexed · last 7 days": one bar per day (UTC), from GET /api/sources/ingestion.
 * The Vyapar home leads with a sales chart; Noviant's equivalent is how much content came in.
 */
export function IngestionChartPanel() {
  const [days, setDays] = useState<Day[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [ref, width] = useBoxWidth();

  useEffect(() => {
    apiFetch<{ days?: Day[] }>("/api/sources/ingestion")
      .then((d) => setDays(d.days ?? []))
      .catch(() => setFailed(true));
  }, []);

  const data = useMemo(() => withWeekday(days ?? []), [days]);
  const total = data.reduce((s, d) => s + d.documents, 0);

  return (
    <section className="db-panel" aria-labelledby="hm-ingest-title">
      <div className="db-panel-header">
        <h2 id="hm-ingest-title" className="db-panel-title type-heading">
          <BarChart3 aria-hidden="true" />
          Documents indexed
          <span className="hm-panel-caption">Last 7 days · {days ? total.toLocaleString() : "–"} total</span>
        </h2>
        <Link href="/dashboard/sources" className="db-panel-link">
          Sources
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>
      <div className="db-panel-body hm-chart-body" ref={ref}>
        {failed ? (
          <PanelEmpty icon={BarChart3} title="Couldn't load the chart" hint="Reload the page to try again." />
        ) : days === null || width === 0 ? (
          <div className="ui-skeleton hm-chart-skel" />
        ) : (
          <IngestionBars data={data} width={width} height={240} />
        )}
      </div>
    </section>
  );
}

type Health = "failing" | "never" | "syncing" | "synced";
const HEALTH: Record<Health, { label: string; color: string; tone: StatusTone }> = {
  synced: { label: "Synced", color: "var(--success)", tone: "success" },
  syncing: { label: "Syncing", color: "var(--accent-fill)", tone: "warning" },
  never: { label: "Not synced yet", color: "var(--text-disabled)", tone: "neutral" },
  failing: { label: "Sync failed", color: "var(--error)", tone: "error" },
};
const healthOf = (s: HomeSource): Health =>
  s.status === "error" ? "failing" : s.status === "syncing" ? "syncing" : !s.lastSyncedAt ? "never" : "synced";

/**
 * Source health: a donut of sync states with a legend, then the sources that need a look first.
 * Same idea as Vyapar's "Sales by category" breakdown next to "Needs attention".
 */
export function SourceHealthPanel({ data }: { data: HomeSource[] }) {
  const counts = (Object.keys(HEALTH) as Health[]).map((h) => ({
    key: h,
    ...HEALTH[h],
    value: data.filter((s) => healthOf(s) === h).length,
  }));
  const slices = counts.filter((c) => c.value > 0);
  const rank: Record<Health, number> = { failing: 0, never: 1, syncing: 2, synced: 3 };
  const rows = [...data].sort((a, b) => rank[healthOf(a)] - rank[healthOf(b)]).slice(0, 4);

  return (
    <section className="db-panel" aria-labelledby="hm-health-title">
      <div className="db-panel-header">
        <h2 id="hm-health-title" className="db-panel-title type-heading">
          <Plug aria-hidden="true" />
          Source health
        </h2>
        <Link href="/dashboard/sources" className="db-panel-link">
          Manage
          <ChevronRight aria-hidden="true" />
        </Link>
      </div>
      <div className="db-panel-body">
        {data.length === 0 ? (
          <PanelEmpty icon={Plug} title="No sources connected" hint="Connect a tool in Sources to start indexing." />
        ) : (
          <>
            <div className="hm-health">
              <div className="hm-donut">
                <PieChart width={148} height={148}>
                  <Pie data={slices} dataKey="value" nameKey="label" innerRadius={50} outerRadius={70} paddingAngle={slices.length > 1 ? 3 : 0} strokeWidth={0} isAnimationActive={false}>
                    {slices.map((c) => (
                      <Cell key={c.key} fill={c.color} />
                    ))}
                  </Pie>
                </PieChart>
                <span className="hm-donut-center" aria-hidden="true">
                  <strong>{data.length}</strong>
                  <span>Sources</span>
                </span>
              </div>
              <ul className="hm-legend">
                {counts.map((c) => (
                  <li key={c.key} data-empty={c.value === 0 || undefined}>
                    <span className="hm-legend-dot" style={{ background: c.color }} aria-hidden="true" />
                    <span className="hm-legend-label">{c.label}</span>
                    <strong>{c.value}</strong>
                  </li>
                ))}
              </ul>
            </div>
            <ul className="hm-health-list">
              {rows.map((s) => {
                const h = HEALTH[healthOf(s)];
                return (
                  <li key={s.id}>
                    <Link href="/dashboard/sources" className="hm-health-row">
                      <SourceLogo type={s.type} size={16} tileSize={28} />
                      <span className="hm-health-main">
                        <span className="hm-health-name">{s.name}</span>
                        <span className="hm-health-sub">
                          {s.lastSyncedAt ? `Synced ${formatTimeAgo(s.lastSyncedAt)}` : "Never synced"} · {s.itemsIndexed.toLocaleString()} items
                        </span>
                      </span>
                      <StatusBadge tone={h.tone}>{h.label}</StatusBadge>
                    </Link>
                  </li>
                );
              })}
            </ul>
            <PlanUsageMeter sources={data} />
          </>
        )}
      </div>
    </section>
  );
}

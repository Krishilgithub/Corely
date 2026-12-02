"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { CountUp } from "./fx/count-up";
import { ShimmerSkeleton } from "./fx/shimmer-skeleton";
import { trackSpotlight } from "./fx/spotlight-card";
import type { WellTone } from "./kpi-tile";

export type StatTone = "neutral" | "success" | "warning" | "error" | "accent";

export type StatTileProps = {
  /** Icon element, e.g. <FileText />. Sits in a gradient well. */
  icon?: ReactNode;
  /** Gradient of the well (the --well-* tokens). Default "accent". */
  well?: WellTone;
  /** What the number counts, e.g. "Indexed documents". */
  label: ReactNode;
  /** A number counts up (CountUp); anything else is shown as is (e.g. "16 h ago"). */
  value: number | ReactNode;
  /** Intl.NumberFormat options for a numeric value. */
  format?: Intl.NumberFormatOptions;
  /** Small text after the number, e.g. "docs" or "%". */
  unit?: ReactNode;
  /** One short factual line under the label: a time window or a real status. Never a made-up trend. */
  note?: ReactNode;
  noteTone?: StatTone;
  /** Makes the whole tile a link (adds the arrow and hover lift). */
  href?: string;
  /** Shows shimmer placeholders instead of the value. */
  loading?: boolean;
  className?: string;
};

/** Written out in full so Tailwind's content scan keeps every variant (it drops class names built from strings). */
const WELL_CLASS: Record<WellTone, string> = {
  accent: "ui-icon-well--accent",
  neutral: "",
  success: "ui-icon-well--success",
  warning: "ui-icon-well--warning",
  muted: "ui-icon-well--muted",
};

/**
 * StatTile: KPI tile. A label row (small icon + label) on top, a count-up number, then
 * one short note. Optional href turns it into a link with a pointer spotlight.
 *
 *   <StatTile icon={<FileText />} label="Indexed documents" value={34} note="All time" href="/dashboard/sources" />
 *   <StatTile icon={<Plug />} label="Connected sources" value={5} note="1 with sync errors" noteTone="error" />
 */
export function StatTile({
  icon,
  well = "accent",
  label,
  value,
  format,
  unit,
  note,
  noteTone = "neutral",
  href,
  loading = false,
  className,
}: StatTileProps) {
  // Layout (metric-card pattern used by Stripe, Vercel and Linear): a quiet label row on top
  // (small icon, label, and the arrow for a tile that opens a page), then the number, then one
  // short factual note. Inside a .ui-metrics strip the tiles share one panel with dividers.
  const body = (
    <>
      <div className="ui-stat__head">
        {icon && (
          <span className={cn("ui-icon-well ui-stat__well", WELL_CLASS[well])} aria-hidden="true">
            {icon}
          </span>
        )}
        <span className="ui-stat__label">{label}</span>
        {href && <ArrowUpRight className="ui-stat__go" aria-hidden="true" />}
      </div>
      <div className="ui-stat__body">
        {loading ? (
          <>
            <ShimmerSkeleton width={88} height={28} radius={8} />
            <ShimmerSkeleton width="60%" height={12} radius={6} />
          </>
        ) : (
          <>
            <span className="ui-stat__value">
              {typeof value === "number" ? <CountUp value={value} format={format} /> : value}
              {unit && <span className="ui-stat__unit">{unit}</span>}
            </span>
            {note && (
              <span className="ui-stat__note" data-tone={noteTone} title={typeof note === "string" ? note : undefined}>
                {noteTone !== "neutral" && <span className="ui-dot" aria-hidden="true" />}
                {note}
              </span>
            )}
          </>
        )}
      </div>
    </>
  );

  const classes = cn("ui-stat fx-spotlight", href && "ui-stat--link", className);
  if (href) {
    return (
      <Link href={href} className={classes} onPointerMove={trackSpotlight} aria-busy={loading || undefined}>
        {body}
      </Link>
    );
  }
  return (
    <div className={classes} aria-busy={loading || undefined}>
      {body}
    </div>
  );
}

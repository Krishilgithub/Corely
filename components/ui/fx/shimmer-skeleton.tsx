import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { skeletonLineWidths, skeletonRadius } from "./fx-utils";

export type ShimmerSkeletonProps = {
  width?: number | string;
  height?: number | string;
  /** Corner radius; default 8. Use "full" for pills and avatars. */
  radius?: number | string | "full";
  /** Render N text lines instead of one block (the last one is shorter). */
  lines?: number;
  className?: string;
  style?: CSSProperties;
};

/**
 * ShimmerSkeleton: a loading placeholder with a soft light sweeping across it (the
 * sweep lives on .ui-skeleton in app/globals.css and stops for reduced motion).
 * Hidden from screen readers; put one role="status" label on the loading region.
 *
 *   <ShimmerSkeleton height={120} radius={14} />
 *   <ShimmerSkeleton lines={3} />
 */
export function ShimmerSkeleton({ width = "100%", height = 16, radius = 8, lines, className, style }: ShimmerSkeletonProps) {
  const r = skeletonRadius(radius);
  if (lines && lines > 1) {
    return (
      <div className={cn("fx-skeleton-lines", className)} style={style} aria-hidden="true">
        {skeletonLineWidths(lines).map((w, i) => (
          <div key={i} className="ui-skeleton" style={{ width: w, height, borderRadius: r }} />
        ))}
      </div>
    );
  }
  return <div className={cn("ui-skeleton", className)} aria-hidden="true" style={{ width, height, borderRadius: r, ...style }} />;
}

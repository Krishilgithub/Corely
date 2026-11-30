/** Pure helpers behind the fx components (kept JSX-free so they can be unit tested). */

/** Whole numbers count in whole steps; fractions and percentages keep their decimals. */
export function countUpDisplay(shown: number, format?: Intl.NumberFormatOptions): number {
  const whole = (format?.maximumFractionDigits ?? 0) === 0 && format?.style !== "percent";
  return whole ? Math.round(shown) : shown;
}

/** Stable cache key for Intl.NumberFormat options (objects passed inline change every render). */
export function formatKey(locale: string | undefined, format: Intl.NumberFormatOptions | undefined): string {
  return `${locale ?? ""}|${JSON.stringify(format ?? {})}`;
}

/** Pointer position inside an element, in px, for the spotlight's CSS variables. */
export function spotlightPoint(rect: { left: number; top: number }, clientX: number, clientY: number) {
  return { x: `${Math.round(clientX - rect.left)}px`, y: `${Math.round(clientY - rect.top)}px` };
}

/** Corner radius for ShimmerSkeleton: "full" means a pill. */
export function skeletonRadius(radius: number | string | "full"): number | string {
  return radius === "full" ? 9999 : radius;
}

/** Widths for an N-line text skeleton: full lines and a shorter last one. */
export function skeletonLineWidths(lines: number): string[] {
  return Array.from({ length: Math.max(0, lines) }, (_, i) => (i === lines - 1 && lines > 1 ? "62%" : "100%"));
}

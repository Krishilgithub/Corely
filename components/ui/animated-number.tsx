"use client";

import { CountUp } from "./fx/count-up";

/**
 * A number that counts up to its value when it scrolls into view, and glides
 * to new values when they change. Shows the final value at once for people
 * who prefer reduced motion. Kept for existing callers; new code should use
 * CountUp from components/ui/fx (same behaviour, more options).
 */
export function AnimatedNumber({
  value,
  format,
  duration = 0.8,
  className,
}: {
  value: number;
  format?: Intl.NumberFormatOptions;
  duration?: number;
  className?: string;
}) {
  return <CountUp value={value} format={format} duration={duration} className={className} />;
}

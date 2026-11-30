"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, useInView, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { countUpDisplay, formatKey } from "./fx-utils";

// useLayoutEffect warns during server rendering; fall back to useEffect there.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type CountUpProps = {
  /** The real number to show. Pass it only once it has loaded; never animate a placeholder. */
  value: number;
  /** Intl.NumberFormat options, e.g. { style: "percent" } or { notation: "compact" }. */
  format?: Intl.NumberFormatOptions;
  /** BCP 47 locale; defaults to the viewer's. */
  locale?: string;
  /** Seconds. Default 0.9. */
  duration?: number;
  /** Seconds to wait before counting. Default 0. */
  delay?: number;
  /** Shown before / after the number (not animated), e.g. "$" or " docs". */
  prefix?: ReactNode;
  suffix?: ReactNode;
  className?: string;
};

/**
 * CountUp: a number that counts up from zero when it scrolls into view, and glides
 * to new values when they change. Tabular figures, formatted with Intl.NumberFormat.
 * People who prefer reduced motion see the final value straight away (set before the
 * first paint, so it never flickers). Screen readers get the final value only.
 *
 *   <CountUp value={1284} />
 *   <CountUp value={0.42} format={{ style: "percent" }} />
 */
export function CountUp({ value, format, locale, duration = 0.9, delay = 0, prefix, suffix, className }: CountUpProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "-10px" });
  const reduce = useReducedMotion();
  const key = formatKey(locale, format);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for locale + format
  const fmt = useMemo(() => new Intl.NumberFormat(locale, format), [key]);
  const [shown, setShown] = useState(0);
  const from = useRef(0);

  // Reduced motion: jump to the value before the browser paints.
  useIsoLayoutEffect(() => {
    if (!reduce) return;
    setShown(value);
    from.current = value;
  }, [reduce, value]);

  useEffect(() => {
    if (reduce || !inView) return;
    const controls = animate(from.current, value, {
      duration,
      delay,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: v => setShown(v),
    });
    from.current = value;
    return () => controls.stop();
  }, [inView, value, duration, delay, reduce]);

  const display = countUpDisplay(shown, format);

  return (
    <span ref={ref} className={cn("tabular", className)}>
      <span className="sr-only">
        {prefix}
        {fmt.format(value)}
        {suffix}
      </span>
      <span aria-hidden="true">
        {prefix}
        {fmt.format(display)}
        {suffix}
      </span>
    </span>
  );
}

"use client";

/*
 * Highlighter from uibrik (https://uibrik.com, free for commercial use), copied in. Changed to an
 * inline span that sweeps once when it scrolls into view, in the brand wash colour.
 *
 * A marker sweeps behind the phrase that matters, left to right, with a slightly uneven edge so it
 * reads as a hand, not a text selection.
 */

import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Highlighter({
  children,
  duration = 0.6,
  delay = 0.25,
  color = "color-mix(in srgb, var(--brand) 20%, transparent)",
  className,
}: {
  children: ReactNode;
  /** Seconds for the marker to sweep across. */
  duration?: number;
  delay?: number;
  /** Marker colour. */
  color?: string;
  className?: string;
}) {
  return (
    <span className={cn("relative inline-block", className)}>
      <motion.span
        aria-hidden
        className="absolute inset-x-[-0.12em] bottom-[0.04em] top-[0.42em] origin-left -rotate-1"
        style={{ borderRadius: "0.3em 0.15em 0.35em 0.1em", backgroundColor: color }}
        initial={{ scaleX: 0 }}
        whileInView={{ scaleX: 1 }}
        viewport={{ once: true, margin: "-80px" }}
        transition={{ duration, delay, ease: [0.65, 0, 0.35, 1] }}
      />
      <span className="relative">{children}</span>
    </span>
  );
}

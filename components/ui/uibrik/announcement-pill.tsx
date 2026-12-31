"use client";

/*
 * AnnouncementPill from uibrik (https://uibrik.com, free for commercial use), copied in and
 * restyled with Noviant tokens. Renders a Next.js Link instead of a plain anchor.
 *
 * The small "New · ..." link above a hero heading. A thin band of light runs once along its
 * border when it appears and again on hover, and the arrow grows a stem as it steps forward.
 */

import Link from "next/link";
import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

export type AnnouncementPillProps = {
  /** Short tag on the left, e.g. "New". Empty hides it. */
  tag?: string;
  children: ReactNode;
  href: string;
  /** When the light runs along the border. */
  shimmer?: "once" | "hover" | "off";
  className?: string;
};

export function AnnouncementPill({ tag = "New", children, href, shimmer = "once", className }: AnnouncementPillProps) {
  const reduce = useReducedMotion();
  // Each bump replays the sweep; one in flight blocks the next.
  const [sweep, setSweep] = useState(0);
  const running = useRef(false);

  const run = () => {
    if (reduce || shimmer === "off" || running.current) return;
    running.current = true;
    setSweep((n) => n + 1);
  };

  useEffect(() => {
    if (shimmer !== "once") return;
    const t = setTimeout(run, 700);
    return () => clearTimeout(t);
    // Only on mount, or when switched to "once".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shimmer]);

  return (
    <Link
      href={href}
      onPointerEnter={run}
      className={cn(
        "group relative inline-flex h-8 max-w-full cursor-pointer items-center gap-2 rounded-full pr-3 text-sm outline-none",
        "bg-[color-mix(in_srgb,var(--surface)_80%,transparent)] backdrop-blur-sm text-text-primary",
        "shadow-[inset_0_0_0_1px_var(--hairline),0_1px_2px_rgb(0_0_0/0.04)] transition-colors duration-200 hover:bg-surface-hover",
        "focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--canvas)]",
        tag ? "pl-1" : "pl-3",
        className
      )}
    >
      {tag && <span className="inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-xs font-semibold text-accent-text">{tag}</span>}
      <span className="truncate font-medium text-text-secondary transition-colors group-hover:text-text-primary">{children}</span>
      <Arrow />

      {/* The border, cut out with a mask, holds the travelling light. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-full p-px"
        style={{
          mask: "linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0)",
          WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
          WebkitMaskComposite: "xor",
        }}
      >
        {sweep > 0 && (
          <motion.span
            key={sweep}
            className="absolute inset-y-0 left-0 w-1/3"
            style={{ background: "linear-gradient(90deg, transparent, var(--brand-text), transparent)" }}
            initial={{ x: "-100%", opacity: 0 }}
            animate={{ x: "300%", opacity: [0, 0.9, 0.9, 0] }}
            transition={{ duration: 0.9, ease: EASE_OUT }}
            onAnimationComplete={() => {
              running.current = false;
            }}
          />
        )}
      </span>
    </Link>
  );
}

// A chevron that steps right on hover while a stem draws in behind it.
function Arrow() {
  return (
    <svg
      aria-hidden
      width={12}
      height={12}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="-ml-0.5 shrink-0 text-icon-secondary transition-colors duration-200 group-hover:text-text-primary"
    >
      <path
        d="M1.5 6h7"
        className="origin-right scale-x-0 opacity-0 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-x-100 group-hover:opacity-100"
        style={{ transformBox: "fill-box" }}
      />
      <path d="M4.5 2.5 8 6 4.5 9.5" className="transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:translate-x-[1.5px]" />
    </svg>
  );
}

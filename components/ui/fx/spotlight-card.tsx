"use client";

import type { CSSProperties, HTMLAttributes, PointerEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { spotlightPoint } from "./fx-utils";

/**
 * Moves the spotlight of any `.fx-spotlight` element to the pointer. Use it when the
 * element is not a SpotlightCard (a Link, a button):
 *
 *   <Link href="…" className="ui-card fx-spotlight" onPointerMove={trackSpotlight}>…</Link>
 */
export function trackSpotlight(e: PointerEvent<HTMLElement>) {
  if (e.pointerType === "touch") return;
  const el = e.currentTarget;
  const { x, y } = spotlightPoint(el.getBoundingClientRect(), e.clientX, e.clientY);
  el.style.setProperty("--spot-x", x);
  el.style.setProperty("--spot-y", y);
}

export type SpotlightCardProps = HTMLAttributes<HTMLDivElement> & {
  children?: ReactNode;
  /** Element to render. Default "div". */
  as?: "div" | "section" | "article";
  /** Diameter of the glow in px. Default 360. */
  size?: number;
  /** Also light up the border near the pointer. Default true. */
  border?: boolean;
  /** Give it the standard card look (surface, hairline, radius-lg). Default true. */
  card?: boolean;
};

/**
 * SpotlightCard: a card with a soft brand-tinted glow that follows the pointer while
 * hovered (React Bits "spotlight card" pattern). The glow is a hover effect only; it
 * does not animate on its own, and touch screens never see it. Colour: --spotlight.
 *
 *   <SpotlightCard className="p-6">…</SpotlightCard>
 */
export function SpotlightCard({
  as: Tag = "div",
  size = 360,
  border = true,
  card = true,
  className,
  style,
  onPointerMove,
  children,
  ...rest
}: SpotlightCardProps) {
  return (
    <Tag
      {...rest}
      className={cn(card && "ui-card", "fx-spotlight", border && "fx-spotlight--border", className)}
      style={{ "--spot-size": `${size}px`, ...style } as CSSProperties}
      onPointerMove={e => {
        trackSpotlight(e);
        onPointerMove?.(e as PointerEvent<HTMLDivElement>);
      }}
    >
      {children}
    </Tag>
  );
}

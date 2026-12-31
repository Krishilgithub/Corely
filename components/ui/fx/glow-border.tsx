import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type GlowBorderProps = {
  children: ReactNode;
  /** Corner radius in px; match the child's radius. Default 16. */
  radius?: number;
  /** Border width in px. Default 1.5. */
  width?: number;
  /** Seconds per lap. Default 7. */
  speed?: number;
  /** Soft outer glow behind the element. Default true. */
  halo?: boolean;
  /** Stop the light running round (a still gradient border). Default false. */
  still?: boolean;
  className?: string;
};

/**
 * GlowBorder: wraps ONE hero element (e.g. the Home "Ask Noviant" card) with a thin
 * light that runs round its border, plus a faint halo. Animated conic gradient
 * (UIArc / React Bits "glow border" pattern) driven by CSS only. Reduced motion: a
 * still gradient border. Use at most once per page.
 *
 *   <GlowBorder radius={16}><div className="ui-card">…</div></GlowBorder>
 */
export function GlowBorder({ children, radius = 16, width = 1.5, speed = 7, halo = true, still = false, className }: GlowBorderProps) {
  return (
    <div
      className={cn("fx-glow", halo && "fx-glow--halo", still && "fx-glow--still", className)}
      style={{ "--glow-radius": `${radius}px`, "--glow-width": `${width}px`, "--glow-speed": `${speed}s` } as CSSProperties}
    >
      {children}
    </div>
  );
}

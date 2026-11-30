import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type GradientTextProps = {
  children: ReactNode;
  as?: "span" | "h1" | "h2" | "h3" | "p";
  /** Slowly shift the gradient (stops for reduced motion). Default false. */
  animate?: boolean;
  className?: string;
};

/**
 * GradientText: brand-gradient text (--gradient-brand, deep orange to amber; tuned
 * for contrast in both themes). Use for ONE short phrase in a hero headline, at
 * 20px or larger. Never for body copy or numbers.
 *
 *   <h1 className="type-display">Ask <GradientText>anything</GradientText></h1>
 */
export function GradientText({ children, as: Tag = "span", animate = false, className }: GradientTextProps) {
  return <Tag className={cn("fx-gradient-text", animate && "fx-gradient-text--animate", className)}>{children}</Tag>;
}

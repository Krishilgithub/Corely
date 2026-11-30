import React from "react";

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  borderRadius?: string | number;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Neutral loading block with a soft shimmer. The colour and the sweep come from
 * .ui-skeleton in app/globals.css (still for reduced motion), so it works in light
 * and dark mode. New code can use ShimmerSkeleton from components/ui/fx.
 */
export function Skeleton({
  width = "100%",
  height = "20px",
  borderRadius = "8px",
  className = "",
  style,
}: SkeletonProps) {
  return (
    <div
      className={`skeleton-loader ui-skeleton ${className}`}
      aria-hidden="true"
      style={{
        width,
        height,
        borderRadius,
        ...style,
      }}
    />
  );
}

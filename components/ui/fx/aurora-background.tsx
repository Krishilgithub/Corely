import { cn } from "@/lib/utils";

export type AuroraBackgroundProps = {
  /** "aurora": soft blurred brand blobs. "grid": a dotted or lined grid. "both" (default). */
  variant?: "aurora" | "grid" | "both";
  /** Grid style. Default "dots". */
  pattern?: "dots" | "lines";
  /** "subtle" (default) for app pages, "vivid" for auth / marketing heroes. */
  intensity?: "subtle" | "vivid";
  /** Where the effect is strongest; it fades out away from here. Default "top". */
  focus?: "top" | "center" | "top-right";
  className?: string;
};

/**
 * AuroraBackground: decorative, absolutely positioned layer (inset 0, pointer-events
 * none, aria-hidden). Put it as the FIRST child of a `position: relative;
 * overflow: hidden` container; content after it paints on top. The blobs drift very
 * slowly; reduced motion keeps them still. Colours: --aurora-1/2/3, --grid-dot/line.
 *
 *   <section className="relative overflow-hidden rounded-2xl">
 *     <AuroraBackground variant="both" />
 *     …content…
 *   </section>
 */
export function AuroraBackground({ variant = "both", pattern = "dots", intensity = "subtle", focus = "top", className }: AuroraBackgroundProps) {
  return (
    <div
      aria-hidden="true"
      className={cn("fx-aurora", `fx-aurora--${intensity}`, `fx-aurora--focus-${focus}`, className)}
    >
      {variant !== "grid" && (
        <>
          <span className="fx-aurora__blob fx-aurora__blob--1" />
          <span className="fx-aurora__blob fx-aurora__blob--2" />
          <span className="fx-aurora__blob fx-aurora__blob--3" />
        </>
      )}
      {variant !== "aurora" && <span className={cn("fx-aurora__grid", `fx-aurora__grid--${pattern}`)} />}
    </div>
  );
}

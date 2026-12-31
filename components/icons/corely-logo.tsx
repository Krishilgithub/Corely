import type { SVGProps } from "react";

/**
 * Noviant logo mark: an "N" made of four offset blocks.
 * The left blocks use the stone tone, the right blocks use charcoal, so the mark
 * stays neutral in light and dark mode (colours come from --logo-* tokens).
 */
export default function CorelyLogo({ size = 16, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...props}
    >
      <path d="M1 1 H4.4 V15 H1 Z" fill="var(--logo-stone)" />
      <path d="M5.1 1 L7.65 5.25 V10.55 L5.1 6.3 Z" fill="var(--logo-stone)" />
      <path d="M8.35 5.45 L10.9 9.7 V15 L8.35 10.75 Z" fill="var(--logo-charcoal)" />
      <path d="M11.6 1 H15 V15 H11.6 Z" fill="var(--logo-charcoal)" />
    </svg>
  );
}

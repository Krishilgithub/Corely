"use client";

import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { useIsCompact } from "@/lib/mobile";
import MobileTabBar from "./MobileTabBar";
import PullToRefresh from "./PullToRefresh";

/**
 * Phone-only floating chrome: the tab bar (with its Create sheet) and pull to refresh.
 * Mounted only at ≤1024px so desktop runs none of their listeners. The top bar is rendered
 * separately by the layout (it sits in the page flow and must be there from the first paint).
 */
export function MobileChrome() {
  const compact = useIsCompact();
  if (!compact) return null;
  return (
    <>
      <MobileTabBar />
      <PullToRefresh />
    </>
  );
}

/**
 * The page card. On phones it is keyed by the address, so each new page plays the
 * slide-in (corely-push-in, see mobile-shell.css). On desktop nothing changes.
 */
export function PageShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const compact = useIsCompact();
  // The first page keeps a fixed key, so it is not mounted twice when the phone layout is
  // detected just after hydration.
  const first = useRef(pathname);
  const key = compact && pathname !== first.current ? pathname : "first";
  return (
    <div key={key} className="db-page-shell">
      {children}
    </div>
  );
}

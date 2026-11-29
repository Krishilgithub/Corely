"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsCompact } from "@/lib/mobile";

/** The id of the slot in the phone top bar that page actions render into. */
export const TOPBAR_ACTIONS_ID = "mobile-topbar-actions";

/**
 * Renders one or two icon actions into the phone top bar (right side, before search and
 * notifications). Renders nothing on desktop, or before the phone top bar has mounted.
 *
 *   <TopBarActions>
 *     <button className="mtb-icon-btn press" aria-label="More">…</button>
 *   </TopBarActions>
 */
export function TopBarActions({ children }: { children: ReactNode }) {
  const compact = useIsCompact();
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!compact) {
      setSlot(null);
      return;
    }
    const found = document.getElementById(TOPBAR_ACTIONS_ID);
    if (found) {
      setSlot(found);
      return;
    }
    // The top bar may mount after the page on the first render; wait for it.
    const observer = new MutationObserver(() => {
      const el = document.getElementById(TOPBAR_ACTIONS_ID);
      if (el) {
        setSlot(el);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [compact]);

  if (!compact || !slot || !slot.isConnected) return null;
  return createPortal(children, slot);
}

export default TopBarActions;

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { openCommandPalette } from "./CommandPalette";
import {
  GO_SHORTCUTS, GO_WINDOW_MS, KEY_HELP, KEY_NEW, KEY_SEARCH, OPEN_HELP_EVENT, OPEN_NEW_EVENT, isEditableTarget,
} from "@/lib/shortcuts";

/** Page for each second key of a G sequence ("h" → "/dashboard"). */
const GO_TARGETS = Object.fromEntries(Object.entries(GO_SHORTCUTS).map(([href, key]) => [key.toLowerCase(), href]));

/**
 * Single-key shortcuts for the dashboard (listed in Help & shortcuts):
 *   G then a letter opens a page, / opens search, C opens the New menu, ? opens Help.
 * They never fire while typing, inside an open menu or list, with Ctrl/⌘/Alt held, or while a dialog is open.
 */
export function GlobalShortcuts() {
  const router = useRouter();

  useEffect(() => {
    let goAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      // Open menus and lists use letters for type-to-jump.
      if ((e.target as HTMLElement | null)?.closest?.('[role="menu"], [role="listbox"], [role="grid"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (goAt && Date.now() - goAt < GO_WINDOW_MS) {
        goAt = 0;
        const href = GO_TARGETS[key];
        if (href) {
          e.preventDefault();
          router.push(href);
        }
        return;
      }
      goAt = 0;

      if (key === "g") {
        goAt = Date.now();
      } else if (e.key === KEY_HELP) {
        e.preventDefault();
        window.dispatchEvent(new Event(OPEN_HELP_EVENT));
      } else if (e.key === KEY_SEARCH) {
        e.preventDefault();
        openCommandPalette();
      } else if (key === KEY_NEW.toLowerCase() && !e.shiftKey) {
        e.preventDefault();
        window.dispatchEvent(new Event(OPEN_NEW_EVENT));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  return null;
}

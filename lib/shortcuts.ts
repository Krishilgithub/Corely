"use client";

import { useEffect, useState } from "react";

/**
 * Dashboard keyboard shortcuts: the one list that the handler (GlobalShortcuts),
 * the hints (sidebar, top bar, command palette) and the Help dialog all read.
 */

/** Press G, then the key, to open the page. */
export const GO_SHORTCUTS: Record<string, string> = {
  "/dashboard": "H",
  "/dashboard/ask-corely": "A",
  "/dashboard/projects": "P",
  "/dashboard/memory": "M",
  "/dashboard/insights": "I",
  "/dashboard/sources": "S",
  "/dashboard/teams": "T",
  "/dashboard/workflows": "W",
  "/dashboard/approvals": "V",
  "/dashboard/settings": ",",
};

/** Single keys that work anywhere outside a text field. */
export const KEY_NEW = "C";
export const KEY_SEARCH = "/";
export const KEY_HELP = "?";

/** How long after G the second key still counts. */
export const GO_WINDOW_MS = 1200;

export function isMacLike(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** "⌘" on Apple devices, "Ctrl" elsewhere. "Ctrl" until mounted, so server and client markup match. */
export function useModKey(): string {
  const [mod, setMod] = useState("Ctrl");
  useEffect(() => {
    if (isMacLike()) setMod("⌘");
  }, []);
  return mod;
}

/** True when a key press belongs to whatever has focus: a text field, an editor or a select. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(type);
  }
  return el.getAttribute("role") === "textbox" || el.getAttribute("role") === "combobox";
}

/** Text for a title tooltip: "Home (G then H)". */
export function withShortcut(label: string, keys: string[] | undefined): string {
  return keys && keys.length ? `${label} (${keys.join(" then ")})` : label;
}

/** The G-sequence for a page, as keys: ["G", "H"]. */
export function goKeys(href: string): string[] | undefined {
  const k = GO_SHORTCUTS[href];
  return k ? ["G", k] : undefined;
}

/** Window events the shortcut handler fires for the top bar to act on. */
export const OPEN_HELP_EVENT = "corely:open-help";
export const OPEN_NEW_EVENT = "corely:open-new";

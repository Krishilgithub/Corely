"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { invalidateApiCache } from "./client-api";

/**
 * Phone and small-tablet layout ("compact"). Matches the CSS breakpoint where the dashboard
 * switches to the phone shell (top bar + bottom tab bar). Keep the two in sync.
 */
export const COMPACT_QUERY = "(max-width: 1024px)";

function subscribe(query: string) {
  return (cb: () => void) => {
    const mq = window.matchMedia(query);
    mq.addEventListener("change", cb);
    return () => mq.removeEventListener("change", cb);
  };
}

/** True on phones and small tablets. False during server rendering. */
export function useIsCompact(): boolean {
  return useSyncExternalStore(
    subscribe(COMPACT_QUERY),
    () => window.matchMedia(COMPACT_QUERY).matches,
    () => false
  );
}

/** A very short vibration, where the device supports it. Used as a "tick" on taps and swipes. */
export function haptic(ms = 8) {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(ms);
  } catch {
    // Some browsers block vibration until the page has been tapped. That is fine.
  }
}

/* ── Pull to refresh ─────────────────────────────────────────────────────────
 * The phone shell's pull-to-refresh calls refreshPage(). Each page registers what "refresh"
 * means for it with useRefreshHandler(fn): usually re-running its main fetch. The spinner
 * stays until every handler's promise settles.
 */
type Handler = () => unknown | Promise<unknown>;
const handlers = new Set<{ current: Handler }>();

/** Register this page's refresh. `fn` may return a promise; the spinner waits for it. */
export function useRefreshHandler(fn: Handler) {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(() => {
    const entry = ref as { current: Handler };
    handlers.add(entry);
    return () => {
      handlers.delete(entry);
    };
  }, []);
}

/** Whether the open page has registered a refresh handler. */
export function hasRefreshHandler() {
  return handlers.size > 0;
}

/** Run every registered refresh handler and wait for all of them. */
export async function refreshPage(): Promise<void> {
  // Pull to refresh always reads fresh data.
  invalidateApiCache();
  await Promise.allSettled([...handlers].map((h) => Promise.resolve().then(() => h.current())));
}

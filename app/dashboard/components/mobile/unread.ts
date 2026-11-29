"use client";

import { useEffect, useSyncExternalStore } from "react";
import { apiFetch } from "@/lib/client-api";
import { NOTIFICATIONS_CHANGED, type NotificationPage } from "../../notifications/notification-utils";

/*
 * Unread notification count for the phone shell (top bar bell dot, Menu badge).
 * One small request (limit=1 returns unreadCount), polled at most every 60s while the
 * tab is visible, and again whenever another part of the app changes read state.
 */

const POLL_MS = 60_000;
let count = 0;
let lastFetch = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: number) {
  if (next === count) return;
  count = next;
  listeners.forEach(l => l());
}

/** Fetch the count now (or join the request already running). */
export function refreshUnread(): Promise<void> {
  if (inFlight) return inFlight;
  lastFetch = Date.now();
  inFlight = apiFetch<NotificationPage>("/api/notifications?limit=1")
    .then(d => set(typeof d?.unreadCount === "number" ? d.unreadCount : 0))
    .catch(() => {
      // Keep the last known count; the next poll tries again.
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** The current unread count. Pass `poll` from exactly one always-mounted place (the top bar). */
export function useUnreadCount(poll = false): number {
  const value = useSyncExternalStore(subscribe, () => count, () => 0);

  useEffect(() => {
    if (!poll) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      if (Date.now() - lastFetch >= POLL_MS - 500) void refreshUnread();
    };
    const start = () => {
      if (!timer) timer = setInterval(tick, POLL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        tick();
        start();
      } else stop();
    };
    const onChanged = () => void refreshUnread();
    void refreshUnread();
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
    };
  }, [poll]);

  return value;
}

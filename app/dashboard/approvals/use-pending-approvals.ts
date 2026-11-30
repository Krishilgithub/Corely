"use client";

import { useEffect, useSyncExternalStore } from "react";
import { apiFetch } from "@/lib/client-api";

/*
 * Pending approvals the signed-in user may decide (nav badges on desktop, phone Menu, Automations).
 * One shared count: fetched on first use, then at most every 60 s while the tab is visible, and
 * again whenever refreshPendingApprovals() is called (after a decision or a new proposal).
 */

const POLL_MS = 60_000;
let count = 0;
let lastFetch = 0;
let inFlight: Promise<void> | null = null;
let pollers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function set(next: number) {
  if (next === count) return;
  count = next;
  listeners.forEach((l) => l());
}

export function refreshPendingApprovals(): Promise<void> {
  if (inFlight) return inFlight;
  lastFetch = Date.now();
  inFlight = apiFetch<{ pending: number }>("/api/approvals/count")
    .then((d) => set(typeof d?.pending === "number" ? d.pending : 0))
    .catch(() => {
      // Keep the last known count.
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

export function usePendingApprovals(): number {
  const value = useSyncExternalStore(subscribe, () => count, () => 0);
  useEffect(() => {
    pollers++;
    if (Date.now() - lastFetch > 5_000) void refreshPendingApprovals();
    if (!timer) {
      timer = setInterval(() => {
        if (document.visibilityState === "visible" && Date.now() - lastFetch >= POLL_MS - 500) void refreshPendingApprovals();
      }, POLL_MS);
    }
    return () => {
      pollers--;
      if (pollers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return value;
}

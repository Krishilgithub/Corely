"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { displayStatus, type Source } from "./source-utils";

/** How often to re-read the list while a sync is running. */
const POLL_MS = 5000;

interface SourcesState {
  sources: Source[];
  /** True until the first request settles. */
  loading: boolean;
  /** True once a request has succeeded, so `sources` is real data. */
  loaded: boolean;
  /** Message of the last failed request, cleared by the next success. */
  error: string | null;
  refreshing: boolean;
  refresh: () => Promise<void>;
  /** Keep polling for `ms` even if nothing is syncing yet (a sync was just started elsewhere). */
  watch: (ms: number) => void;
  /** Local change shown until the next refresh (for example "syncing" right after Sync now). */
  patchSource: (id: string, patch: Partial<Source>) => void;
}

const SourcesContext = createContext<SourcesState | null>(null);

/**
 * The one place the Sources page reads GET /api/sources. Both the main column and
 * the right rail use it, so the list is fetched once.
 * It polls only while a source is syncing (or briefly after a sync was started),
 * and pauses while the tab is hidden.
 */
export function SourcesProvider({ children }: { children: ReactNode }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [watchUntil, setWatchUntil] = useState(0);
  const inFlight = useRef<Promise<void> | null>(null);

  const refresh = useCallback(() => {
    // Share a running request instead of starting a second one.
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      setRefreshing(true);
      try {
        const data = await apiFetch<{ sources?: Source[] }>("/api/sources");
        setSources(data?.sources ?? []);
        setLoaded(true);
        setError(null);
      } catch (err) {
        setError(errorMessage(err, "Couldn't load your sources."));
      } finally {
        setRefreshing(false);
        setLoading(false);
        inFlight.current = null;
      }
    })();
    inFlight.current = run;
    return run;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const anySyncing = sources.some((s) => displayStatus(s) === "syncing");
  const watching = watchUntil > 0;

  useEffect(() => {
    if (!anySyncing && !watching) return;
    const visible = () => document.visibilityState === "visible";
    const timer = window.setInterval(() => {
      if (visible()) void refresh();
    }, POLL_MS);
    // Catch up as soon as the tab is shown again.
    const onVisibility = () => {
      if (visible()) void refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const stopWatch = watching ? window.setTimeout(() => setWatchUntil(0), Math.max(0, watchUntil - Date.now())) : undefined;
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stopWatch);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [anySyncing, watching, watchUntil, refresh]);

  const watch = useCallback((ms: number) => {
    setWatchUntil((prev) => Math.max(prev, Date.now() + ms));
  }, []);

  const patchSource = useCallback((id: string, patch: Partial<Source>) => {
    setSources((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const value = useMemo<SourcesState>(
    () => ({ sources, loading, loaded, error, refreshing, refresh, watch, patchSource }),
    [sources, loading, loaded, error, refreshing, refresh, watch, patchSource]
  );

  return <SourcesContext.Provider value={value}>{children}</SourcesContext.Provider>;
}

export function useSources(): SourcesState {
  const ctx = useContext(SourcesContext);
  if (!ctx) throw new Error("useSources must be used inside <SourcesProvider>");
  return ctx;
}

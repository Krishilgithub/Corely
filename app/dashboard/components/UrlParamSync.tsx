"use client";

import { Suspense, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";

export type UrlParamSyncProps<T extends string> = {
  /** The search param, e.g. "status" for /dashboard/sources?status=failed. */
  name: string;
  /** The page's own state for this filter or tab. */
  value: T;
  onChange: (value: T) => void;
  /** Values the param may take; anything else in the address reads as `defaultValue`. Omit to accept any. */
  values?: readonly T[];
  /** What "no param" means. Never written to the address. */
  defaultValue: T;
};

/**
 * Keeps one filter or tab that a page holds in React state in step with a search param, both ways:
 * - the address → state: a link to the same page with a new value (a KPI tile, back/forward)
 *   applies it, also while the page is open;
 * - state → the address: choosing a filter on the page updates the param (history.replaceState,
 *   no navigation), so the address always says what is shown and a link to another value is a
 *   real change.
 * On first mount without the param, the page's own state wins (it is written to the address).
 * Renders nothing; it has its own Suspense boundary because useSearchParams needs one in Next 15.
 * Mount it only while the filter it drives is on screen, and give filters of different views of one
 * page different names (see the Memory page).
 */
export function UrlParamSync<T extends string>(props: UrlParamSyncProps<T>) {
  return (
    <Suspense fallback={null}>
      <Sync {...props} />
    </Suspense>
  );
}

function parse<T extends string>(raw: string | null, values: readonly T[] | undefined, defaultValue: T): T {
  if (raw === null || raw === "") return defaultValue;
  return !values || (values as readonly string[]).includes(raw) ? (raw as T) : defaultValue;
}

function Sync<T extends string>({ name, value, onChange, values, defaultValue }: UrlParamSyncProps<T>) {
  const search = useSearchParams();
  const fromUrl = parse(search.get(name), values, defaultValue);

  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  // The address value seen last time, and one handed to onChange that the page hasn't rendered yet.
  const seen = useRef<T | null>(null);
  const waiting = useRef<T | null>(null);

  // The address → state: on mount, then whenever the address's value changes.
  useEffect(() => {
    let next = fromUrl;
    if (seen.current === null) {
      seen.current = fromUrl;
      // First mount: read the address itself, as useSearchParams lags a history.replaceState made
      // just before (it updates in a transition).
      const raw = new URLSearchParams(window.location.search).get(name);
      if (raw === null) return;
      next = parse(raw, values, defaultValue);
    } else {
      if (seen.current === fromUrl) return;
      seen.current = fromUrl;
    }
    if (next !== value) {
      waiting.current = next;
      onChangeRef.current(next);
    }
    // values is usually an inline array; its contents only matter on first mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromUrl, value, name, defaultValue]);

  // State → the address.
  useEffect(() => {
    if (waiting.current !== null) {
      if (value === waiting.current) waiting.current = null;
      return;
    }
    const url = new URL(window.location.href);
    const want = value === defaultValue ? null : value;
    if (url.searchParams.get(name) === want) return;
    if (want === null) url.searchParams.delete(name);
    else url.searchParams.set(name, want);
    // null state: Next.js copies its own history state in and updates useSearchParams (passing its
    // state back would make it skip that).
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [value, name, defaultValue]);

  return null;
}

/**
 * The param's value from the current address, for the first state of a component that only ever
 * mounts in the browser (a tab panel or view shown after data loads), so it starts filtered
 * instead of loading twice. Don't use it for state that is server-rendered: it would not hydrate.
 */
export function initialUrlParam<T extends string>(name: string, values: readonly T[] | undefined, defaultValue: T): T {
  if (typeof window === "undefined") return defaultValue;
  return parse(new URLSearchParams(window.location.search).get(name), values, defaultValue);
}

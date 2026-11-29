"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { COMPACT_QUERY, useIsCompact } from "@/lib/mobile";
import SettingsHome from "./SettingsHome";
import { DEFAULT_SETTINGS_TAB } from "./tabs";

/**
 * What opens at /dashboard/settings.
 * Computers: the first tab, so there is something to edit straight away (as before).
 * Phones: the grouped Settings list; tapping a row opens that tab as its own page.
 */
export default function SettingsLanding() {
  const compact = useIsCompact();
  const router = useRouter();

  useEffect(() => {
    // useIsCompact is false until hydration finishes, so ask the browser directly.
    if (!window.matchMedia(COMPACT_QUERY).matches) router.replace(`/dashboard/settings/${DEFAULT_SETTINGS_TAB}`);
  }, [compact, router]);

  return compact ? <SettingsHome /> : null;
}

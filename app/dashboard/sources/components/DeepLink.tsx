"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Opens something when one of `params` is in the URL (the phone Create sheet links to
 * /dashboard/sources?add=1 and ?upload=1), then removes that param and keeps the others.
 * Render it inside <Suspense>: useSearchParams needs a boundary in Next 15.
 */
export function DeepLink({ params, onOpen }: { params: string[]; onOpen: (param: string) => void }) {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  const hit = params.find((p) => search.get(p) !== null) ?? null;

  useEffect(() => {
    if (!hit) return;
    onOpenRef.current(hit);
    const next = new URLSearchParams(search.toString());
    next.delete(hit);
    const rest = next.toString();
    router.replace(`${pathname}${rest ? `?${rest}` : ""}`, { scroll: false });
  }, [hit, search, router, pathname]);

  return null;
}

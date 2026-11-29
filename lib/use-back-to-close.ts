"use client";

import { useLayoutEffect, useRef } from "react";

/*
 * The phone's back button (or back gesture, or the browser's Back) closes the open pop-up
 * instead of leaving the page, like a native app. Adapted from the Vyapar app's hook.
 *
 * How: opening a pop-up adds one history entry for the same address, marked with "__cp".
 * Back goes to the entry before it; we catch that in the capture phase (before Next.js's own
 * popstate listener), close the pop-up, and keep Next.js from treating it as a page change.
 * Closing the pop-up another way (X, Cancel, tapping outside) steps back over its entry,
 * so Back never needs pressing twice.
 */

type Entry = { id: number; close: () => void; href: string };

const stack: Entry[] = [];
let nextId = 1;
/** Back steps we made ourselves, whose popstate is not a person pressing Back. */
let ownBacks = 0;

const markerOf = (state: unknown) => (state as { __cp?: number } | null)?.__cp ?? 0;

function onPopState(e: PopStateEvent) {
  if (ownBacks > 0) {
    ownBacks--;
    e.stopImmediatePropagation();
    // A page change slipped in between our step back and the browser doing it, so we landed on a
    // pop-up's own entry instead of before it. Step forward again to the new page.
    if (markerOf(history.state) && !stack.some((s) => s.id === markerOf(history.state))) {
      ownBacks++;
      history.forward();
    }
    return;
  }
  if (!stack.length) return;
  const here = markerOf(history.state);
  const closing = stack.filter((s) => s.id > here);
  if (!closing.length) return;
  // This Back press belongs to the pop-ups: the page itself has not changed.
  e.stopImmediatePropagation();
  const first = closing[0];
  for (const s of closing.reverse()) {
    stack.splice(stack.indexOf(s), 1);
    s.close();
  }
  // Keep the address the page had while the pop-up was open (pages may tidy ?new=1 away).
  if (location.href !== first.href) history.replaceState(history.state, "", first.href);
}

function noteHref() {
  const top = stack[stack.length - 1];
  if (top) top.href = location.href;
}

if (typeof window !== "undefined") {
  // Capture runs before Next.js's own listener, so it can be stopped for pop-up steps.
  window.addEventListener("popstate", onPopState, { capture: true });
  window.addEventListener("pointerdown", noteHref, { capture: true });
}

/** True while a pop-up is open. */
export function hasOpenPopup() {
  return stack.length > 0;
}

/**
 * Close this pop-up when the person presses Back. `open` is whether it shows now;
 * `close` hides it (it is called only for a Back press).
 */
export function useBackToClose(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  });

  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") return;
    const entry: Entry = { id: nextId++, close: () => closeRef.current(), href: "" };
    let pushed = false;
    // Wait one moment, so a page that tidies its address as the pop-up opens (?new=1) does so first.
    const timer = setTimeout(() => {
      pushed = true;
      entry.href = location.href;
      stack.push(entry);
      history.pushState({ ...(history.state ?? {}), __cp: entry.id }, "", location.href);
    }, 0);
    const later = [setTimeout(noteHref, 300), setTimeout(noteHref, 1000)];
    return () => {
      clearTimeout(timer);
      later.forEach(clearTimeout);
      const i = stack.indexOf(entry);
      // Still listed means it was closed some other way than Back: take its history entry away
      // again, if we are still on it (a page change in the meantime leaves it, which is harmless).
      if (pushed && i >= 0) {
        stack.splice(i, 1);
        if (markerOf(history.state) === entry.id) {
          ownBacks++;
          history.back();
        }
      }
    };
  }, [open]);
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { haptic, hasRefreshHandler, refreshPage } from "@/lib/mobile";

/*
 * Pull to refresh, like iPhone lists (phones and touch tablets only).
 * At the very top of a page, pull down with one finger: a spinner follows with some resistance.
 * Let go past the line and the page's own refresh runs (useRefreshHandler), or the route
 * re-renders when the page registered none. The spinner stays until it finishes.
 */

const TRIGGER = 64; // how far the spinner must come down before letting go refreshes
const MAX = 120;
const MIN_SPIN_MS = 600;

function Spinner({ progress, spinning }: { progress: number; spinning: boolean }) {
  // Twelve short bars in a circle, the classic iOS activity indicator.
  const shown = spinning ? 12 : Math.round(progress * 12);
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" className={spinning ? "mptr-spin" : undefined} aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => (
        <rect
          key={i}
          x="11"
          y="1.5"
          width="2"
          height="6"
          rx="1"
          fill="currentColor"
          opacity={i < shown ? 0.25 + (0.75 * (i + 1)) / 12 : 0}
          transform={`rotate(${i * 30} 12 12)`}
        />
      ))}
    </svg>
  );
}

/** True when `el` or a parent between it and the page scrolls sideways (chip rows, tables). */
function inSidewaysScroller(el: Element | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
    }
  }
  return false;
}

export default function PullToRefresh() {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let start: { x: number; y: number } | null = null;
    let pulled = 0;
    let running = false;
    let armed = false;

    const onStart = (e: TouchEvent) => {
      if (running || window.scrollY > 0 || e.touches.length !== 1) return;
      const target = e.target as HTMLElement;
      // Not inside dialogs and sheets, form fields, or rows that scroll sideways.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (target.closest('[role="dialog"], .mtab, input, textarea, select, [contenteditable="true"]')) return;
      if (inSidewaysScroller(target)) return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      armed = false;
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const dy = e.touches[0].clientY - start.y;
      const dx = Math.abs(e.touches[0].clientX - start.x);
      if (dy <= 0 || dx > dy || window.scrollY > 0) {
        pulled = 0;
        setPull(0);
        if (dy < 0 || dx > dy) start = null;
        return;
      }
      // Rubber band: the further you pull, the slower it moves.
      pulled = Math.min(MAX, MAX * (1 - Math.exp(-dy / 220)));
      if (pulled >= TRIGGER && !armed) {
        armed = true;
        haptic(10);
      } else if (pulled < TRIGGER) armed = false;
      setPull(pulled);
    };
    const onEnd = () => {
      if (!start) return;
      start = null;
      const amount = pulled;
      pulled = 0;
      setPull(0);
      if (amount >= TRIGGER) void refresh();
    };
    const refresh = async () => {
      running = true;
      setBusy(true);
      const started = Date.now();
      try {
        if (hasRefreshHandler()) await refreshPage();
        else routerRef.current.refresh();
      } finally {
        // Keep the spinner up for a moment so it doesn't just flash.
        await new Promise(r => setTimeout(r, Math.max(0, MIN_SPIN_MS - (Date.now() - started))));
        running = false;
        setBusy(false);
      }
    };

    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd);
    window.addEventListener("touchcancel", onEnd);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  const visible = busy || pull > 4;
  const y = busy ? 18 : Math.max(0, pull - 24);
  return (
    <div
      className="mptr"
      role="status"
      aria-live="polite"
      data-visible={visible ? "true" : "false"}
      data-dragging={pull > 0 && !busy ? "true" : "false"}
      style={{ transform: `translate3d(0, ${y}px, 0)` }}
    >
      <span className="mptr-bubble">
        <Spinner progress={Math.min(1, pull / TRIGGER)} spinning={busy} />
      </span>
      <span className="sr-only">{busy ? "Refreshing" : ""}</span>
    </div>
  );
}

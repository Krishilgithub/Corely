"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Home, Link2, Menu, MessageSquare, Plus, type LucideIcon } from "lucide-react";
import { haptic } from "@/lib/mobile";
import CreateSheet from "./CreateSheet";
import { activeTabIndex } from "./routes";

/*
 * The phone's tab bar (≤1024px), after Vyapar's iOS-style floating bar.
 *
 * - A glass capsule with Home, Ask, Sources and Menu, and a separate round orange "+" (Create).
 * - The open tab sits on a pill. Tap a tab and the pill moves at once, before the page loads.
 * - Press and slide along the bar to scrub between tabs: the pill follows, with a tick per tab,
 *   and the tab under your finger opens when you let go.
 * - Swipe up on the bar to open Create.
 * - Scrolling down shrinks the bar to the open tab; scrolling up (or tapping it) grows it back.
 *   html[data-nav-hidden] is set meanwhile so bars docked above (.nav-follow) move with it.
 * - While the on-screen keyboard is up (touch screens) the bar steps aside: html[data-keyboard].
 */

type Tab = { href: string; label: string; icon: LucideIcon };

const TABS: Tab[] = [
  { href: "/dashboard", label: "Home", icon: Home },
  { href: "/dashboard/ask-corely", label: "Ask", icon: MessageSquare },
  { href: "/dashboard/sources", label: "Sources", icon: Link2 },
  { href: "/dashboard/menu", label: "Menu", icon: Menu },
];

/** Shrinks the bar while scrolling down. The state belongs to one page, so a new page shows the full bar. */
function useMinimizeOnScroll(enabled: boolean, pathname: string) {
  const [minOn, setMinOn] = useState<string | null>(null);
  const path = useRef(pathname);
  useEffect(() => {
    path.current = pathname;
  }, [pathname]);
  useEffect(() => {
    if (!enabled) return;
    let last = window.scrollY;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const y = window.scrollY;
        const nearBottom = window.innerHeight + y >= document.documentElement.scrollHeight - 24;
        if (y < 64 || nearBottom) setMinOn(null);
        else if (y > last + 8) setMinOn(path.current);
        else if (y < last - 8) setMinOn(null);
        if (Math.abs(y - last) > 8) last = y;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [enabled]);
  const minimized = enabled && minOn === pathname;
  useEffect(() => {
    const el = document.documentElement;
    if (minimized) el.dataset.navHidden = "1";
    else delete el.dataset.navHidden;
    return () => {
      delete el.dataset.navHidden;
    };
  }, [minimized]);
  return [minimized, () => setMinOn(null)] as const;
}

/** Field types that do not open the on-screen keyboard. */
const NO_KEYBOARD = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "file", "color", "image"]);

function opensKeyboard(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && !NO_KEYBOARD.has(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

/** True while a text field has focus on a touch screen (so the on-screen keyboard is up). */
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const touch = window.matchMedia("(pointer: coarse)");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      if (timer) clearTimeout(timer);
      // A short wait so moving from one field to the next doesn't flash the bar.
      timer = setTimeout(() => setUp(touch.matches && opensKeyboard(document.activeElement)), 60);
    };
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  useEffect(() => {
    const el = document.documentElement;
    if (up) el.dataset.keyboard = "1";
    else delete el.dataset.keyboard;
    return () => {
      delete el.dataset.keyboard;
    };
  }, [up]);
  return up;
}

export default function MobileTabBar() {
  const pathname = usePathname() ?? "/dashboard";
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const activeIndex = activeTabIndex(pathname);

  // The pill sits on: the tab under the finger while scrubbing, the tab just tapped, or the open page.
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [pending, setPending] = useState<{ index: number; from: string } | null>(null);
  const pendingIndex = pending && pending.from === pathname ? pending.index : null;
  const pillIndex = scrubIndex ?? pendingIndex ?? activeIndex;

  const [minimized, expand] = useMinimizeOnScroll(!createOpen, pathname);
  const away = useKeyboardUp();

  const tabRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const gesture = useRef<{ id: number; x: number; y: number; t: number; scrubbing: boolean; last: number | null } | null>(null);
  const suppressClick = useRef(false);
  const detach = useRef<(() => void) | null>(null);

  const indexAt = (x: number): number | null => {
    for (let i = 0; i < tabRefs.current.length; i++) {
      const el = tabRefs.current[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && x >= r.left - 3 && x <= r.right + 3) return i;
    }
    return null;
  };

  const go = (i: number) => {
    setPending({ index: i, from: pathname });
    if (i !== activeIndex) router.push(TABS[i].href);
  };

  function endGesture() {
    gesture.current = null;
    detach.current?.();
    detach.current = null;
  }
  useEffect(() => () => detach.current?.(), []);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (minimized) return;
    detach.current?.();
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, scrubbing: false, last: null };
    suppressClick.current = false;

    // Follow the finger on the whole window, so a swipe that leaves the bar still counts.
    const onMove = (ev: PointerEvent) => {
      const g = gesture.current;
      if (!g || g.id !== ev.pointerId) return;
      const dx = ev.clientX - g.x;
      const dy = ev.clientY - g.y;
      if (!g.scrubbing && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        g.scrubbing = true;
        suppressClick.current = true;
      }
      if (g.scrubbing) {
        const i = indexAt(ev.clientX);
        if (i !== null && i !== g.last) {
          g.last = i;
          setScrubIndex(i);
          haptic();
        }
      }
    };
    const onUp = (ev: PointerEvent) => {
      const g = gesture.current;
      if (!g || g.id !== ev.pointerId) return;
      endGesture();
      const dx = ev.clientX - g.x;
      const dy = ev.clientY - g.y;
      const fast = ev.timeStamp - g.t < 700;
      if (!g.scrubbing && dy < -28 && Math.abs(dy) > Math.abs(dx) * 1.4 && fast) {
        // Swipe up: open Create.
        suppressClick.current = true;
        haptic(12);
        setCreateOpen(true);
        return;
      }
      if (g.scrubbing) {
        if (g.last !== null) go(g.last);
        setScrubIndex(null);
      }
    };
    const onCancel = () => {
      endGesture();
      setScrubIndex(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    detach.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  };

  const scrubbing = scrubIndex !== null;

  return (
    <>
      <nav
        className="mtab"
        aria-label="Main"
        data-away={away ? "true" : "false"}
        data-min={minimized ? "true" : "false"}
        aria-hidden={away || undefined}
        inert={away || undefined}
      >
        <div className="mtab-inner">
          <div
            className="mtab-capsule glass"
            onPointerDown={onPointerDown}
            onClickCapture={e => {
              if (suppressClick.current) {
                e.preventDefault();
                e.stopPropagation();
                suppressClick.current = false;
              }
            }}
            onClick={() => {
              if (minimized) expand();
            }}
          >
            <span
              className="mtab-pill"
              data-scrubbing={scrubbing ? "true" : "false"}
              aria-hidden="true"
              style={{ transform: `translateX(${Math.max(0, pillIndex) * 100}%)${scrubbing ? " scale(1.04)" : ""}` }}
            />
            {TABS.map((t, i) => {
              const Icon = t.icon;
              const hidden = minimized && i !== pillIndex;
              const selected = pillIndex === i;
              return (
                <div key={t.href} className="mtab-slot" data-hidden={hidden ? "true" : "false"} aria-hidden={hidden || undefined}>
                  <Link
                    ref={el => {
                      tabRefs.current[i] = el;
                    }}
                    href={t.href}
                    className="mtab-tab"
                    data-selected={selected ? "true" : "false"}
                    data-pop={selected && scrubbing ? "true" : "false"}
                    aria-current={activeIndex === i ? "page" : undefined}
                    aria-label={minimized ? `${t.label}. Tap to show all tabs` : undefined}
                    tabIndex={hidden ? -1 : undefined}
                    draggable={false}
                    onClick={(e: ReactMouseEvent) => {
                      if (minimized) {
                        // A tap on the small bar only grows it back.
                        e.preventDefault();
                        expand();
                        return;
                      }
                      haptic(6);
                      setPending({ index: i, from: pathname });
                    }}
                  >
                    <span className="mtab-icon">
                      <Icon size={23} strokeWidth={selected ? 2.2 : 1.8} aria-hidden="true" />
                    </span>
                    <span className="mtab-label">{t.label}</span>
                  </Link>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="mtab-plus"
            data-open={createOpen ? "true" : "false"}
            aria-label={createOpen ? "Close create menu" : "Create"}
            aria-expanded={createOpen}
            aria-haspopup="dialog"
            onClick={() => {
              haptic(10);
              setCreateOpen(o => !o);
            }}
          >
            <span className="mtab-plus-shine" aria-hidden="true" />
            <span className="mtab-plus-icon" aria-hidden="true">
              <Plus size={28} strokeWidth={2.4} />
            </span>
          </button>
        </div>
      </nav>
      <CreateSheet open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  );
}

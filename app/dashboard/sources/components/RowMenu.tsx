"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

export type RowMenuItem =
  | { kind?: "item"; label: string; icon?: ReactNode; danger?: boolean; onSelect: () => void }
  | { kind: "divider" };

/**
 * "More options" menu for a source card or row. Keyboard: Enter/Space opens and
 * focuses the first item, arrow keys / Home / End move, Escape closes and returns
 * focus to the trigger. Clicking outside closes it.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = entries.indexOf(document.activeElement as HTMLElement);
    const focusAt = (n: number) => entries[(n + entries.length) % entries.length]?.focus();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusAt(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusAt(i - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusAt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusAt(entries.length - 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="src-menu-wrap src-source__more">
      <button
        ref={triggerRef}
        type="button"
        className="ui-icon-btn ui-icon-btn--sm src-more-btn"
        aria-label={label}
        title="More options"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open && (
        <div ref={menuRef} id={menuId} role="menu" aria-label={label} className="ui-popover src-menu" onKeyDown={onKeyDown}>
          {items.map((item, idx) =>
            item.kind === "divider" ? (
              <div key={`divider-${idx}`} role="separator" className="src-menu__divider" />
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={`ui-menu-item${item.danger ? " ui-menu-item--danger" : ""}`}
                onClick={() => {
                  setOpen(false);
                  // Return focus to the trigger first, so a dialog opened next restores focus there.
                  triggerRef.current?.focus();
                  item.onSelect();
                }}
              >
                {item.icon}
                {item.label}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

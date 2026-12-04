"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";

export type MoreMenuItem =
  | {
      kind?: "item";
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      /** Opens a page instead of running onSelect. */
      href?: string;
      onSelect?: () => void;
    }
  | { kind: "divider" };

type Props = {
  /** Accessible name for the trigger and the menu, e.g. "More team actions". */
  label: string;
  items: MoreMenuItem[];
  /** "md" (40px, page headers) or "sm" (32px, rows and cards). */
  size?: "md" | "sm";
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
};

/**
 * The "…" button that holds a page's or row's less-used actions.
 * Keyboard: Enter/Space opens it and focuses the first item, arrow keys / Home / End move,
 * Escape closes it and returns focus to the button. A click outside closes it.
 */
export function MoreMenu({ label, items, size = "md", className, triggerClassName, menuClassName }: Props) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);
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

  const close = () => {
    setOpen(false);
    // Return focus to the trigger first, so a dialog opened next restores focus there.
    triggerRef.current?.focus();
  };

  return (
    <div className={cn("ui-more-menu-wrap", className)}>
      <button
        ref={triggerRef}
        type="button"
        className={cn("ui-icon-btn", size === "sm" && "ui-icon-btn--sm", triggerClassName)}
        aria-label={label}
        title="More"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open && (
        <div ref={menuRef} id={menuId} role="menu" aria-label={label} className={cn("ui-popover ui-more-menu", menuClassName)} onKeyDown={onKeyDown}>
          {items.map((item, idx) => {
            if (item.kind === "divider") return <div key={`divider-${idx}`} role="separator" className="ui-more-menu__divider" />;
            const cls = cn("ui-menu-item", item.danger && "ui-menu-item--danger");
            if (item.href && !item.disabled) {
              return (
                <Link key={item.label} href={item.href} role="menuitem" tabIndex={-1} className={cls} onClick={() => setOpen(false)}>
                  {item.icon}
                  {item.label}
                </Link>
              );
            }
            return (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={cls}
                disabled={item.disabled}
                aria-disabled={item.disabled || undefined}
                onClick={() => {
                  close();
                  item.onSelect?.();
                }}
              >
                {item.icon}
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

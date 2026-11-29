"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

// Open dialogs, innermost last. Only the top one handles Escape and Tab, so a
// confirm opened over another dialog closes on its own.
const openStack: symbol[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible modal dialog. Renders in a portal with role="dialog" and aria-modal,
 * traps Tab focus inside, closes on Escape and backdrop click, locks page scroll,
 * and returns focus to whatever opened it.
 *
 * Use this for every modal in the dashboard instead of hand-rolled overlays.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  dismissible = true,
  initialFocus,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons row, rendered right-aligned at the bottom. */
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /** When false, Escape and backdrop clicks do nothing (use while a request is in flight). */
  dismissible?: boolean;
  /** CSS selector inside the dialog to focus first; defaults to the first focusable element. */
  initialFocus?: string;
  className?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const token = Symbol("dialog");
    openStack.push(token);
    const isTop = () => openStack[openStack.length - 1] === token;
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const panel = panelRef.current;
    const first =
      (initialFocus && panel?.querySelector<HTMLElement>(initialFocus)) ||
      panel?.querySelector<HTMLElement>(`.ui-dialog__body ${FOCUSABLE}`) ||
      panel?.querySelector<HTMLElement>(FOCUSABLE) ||
      panel;
    requestAnimationFrame(() => first?.focus());

    // Escape listens in the bubble phase, so a menu or select inside the dialog
    // that handles Escape itself (and calls preventDefault) closes first.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !isTop() || !dismissibleRef.current) return;
      e.preventDefault();
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isTop()) return;
      if (e.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keydown", onEscape);
      const i = openStack.indexOf(token);
      if (i !== -1) openStack.splice(i, 1);
      if (openStack.length === 0) document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
    // Only re-run when the dialog opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="ui-dialog__backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn("ui-dialog", `ui-dialog--${size}`, className)}
      >
        <div className="ui-dialog__header">
          <div className="ui-dialog__titles">
            <h2 id={titleId} className="ui-dialog__title">
              {title}
            </h2>
            {description && (
              <p id={descId} className="ui-dialog__description">
                {description}
              </p>
            )}
          </div>
          {dismissible && (
            <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={onClose} aria-label="Close dialog">
              <X size={16} />
            </button>
          )}
        </div>
        {children !== undefined && <div className="ui-dialog__body">{children}</div>}
        {footer && <div className="ui-dialog__footer">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

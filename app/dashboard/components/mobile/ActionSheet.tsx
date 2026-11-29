"use client";

import type { ReactNode } from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow, type ListTone } from "@/components/ui/list-group";
import { haptic } from "@/lib/mobile";
import "./mobile-bits.css";

/*
 * Phone-only helpers shared by the Projects, Teams and Automations pages:
 * an action sheet (the phone version of a "⋯" menu), the "⋯" button that opens it,
 * and a horizontally scrolling chip row for status filters.
 */

export type SheetAction = {
  label: string;
  hint?: string;
  icon?: LucideIcon;
  tone?: ListTone;
  destructive?: boolean;
  /** Leave the action out (e.g. no permission). */
  hidden?: boolean;
  onSelect: () => void;
};

/**
 * A bottom sheet listing actions, like an iPhone action sheet. Picking one closes the sheet first
 * and runs the action once it has gone, so a confirm it opens doesn't fight the closing sheet.
 */
export function ActionSheet({
  open,
  onClose,
  title,
  description,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  actions: SheetAction[];
}) {
  const pick = (a: SheetAction) => {
    haptic();
    onClose();
    setTimeout(a.onSelect, 260);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size="sm"
      className="mb-sheet"
      footer={
        <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose}>
          Cancel
        </button>
      }
    >
      <ListGroup>
        {actions
          .filter((a) => !a.hidden)
          .map((a) => (
            <ListRow
              key={a.label}
              icon={a.icon}
              tone={a.tone}
              label={a.label}
              hint={a.hint}
              destructive={a.destructive}
              chevron={false}
              onClick={() => pick(a)}
            />
          ))}
      </ListGroup>
    </Dialog>
  );
}

/** Round "⋯" button for the phone top bar (render it inside <TopBarActions>); opens an action sheet. */
export function MoreButton({ onClick, label = "More actions" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      className="mtb-icon-btn press"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={() => {
        haptic();
        onClick();
      }}
    >
      <MoreHorizontal size={20} aria-hidden="true" />
    </button>
  );
}

export type Chip<T extends string> = { value: T; label: string; count?: number };

/** Status filter as a row of pills that scrolls sideways instead of wrapping. */
export function ChipRow<T extends string>({
  label,
  value,
  onChange,
  chips,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  chips: Chip<T>[];
  className?: string;
}) {
  return (
    <div className={`mb-chips${className ? ` ${className}` : ""}`} role="radiogroup" aria-label={label}>
      {chips.map((c) => {
        const on = c.value === value;
        return (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={on}
            className="mb-chip press"
            onClick={() => {
              if (!on) haptic();
              onChange(c.value);
            }}
          >
            {c.label}
            {c.count !== undefined && <span className="mb-chip__count">{c.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

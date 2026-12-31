"use client";

import type { ReactNode } from "react";
import { Check, Info, Lock } from "lucide-react";
import { usePathname } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { useIsCompact } from "@/lib/mobile";
import { settingsTabForPath } from "./tabs";

// Permission names, plain labels and groups live in a plain .ts file so tests can import them.
import { PERMISSION_GROUPS, PERMISSION_OPTIONS, permissionLabel, sortPermissions, type PermissionOption } from "./permission-options";
export { PERMISSION_GROUPS, PERMISSION_OPTIONS, permissionLabel, sortPermissions, type PermissionOption };

export const MANAGE_MEMBERS = "teams:manage";
/** Sign-in policy: SSO, domains, SCIM, "Require two-factor". */
export const MANAGE_SETTINGS = "settings:manage";

/** The roles editor's permission checkboxes, one titled group per area. */
export function PermissionChecklist({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="settings-checkbox-list" style={{ gap: 16 }}>
      {PERMISSION_GROUPS.map((group) => (
        <div key={group.title} role="group" aria-label={group.title} className="settings-checkbox-list">
          <p className="type-caption" style={{ fontWeight: 600 }}>{group.title}</p>
          {group.permissions.map((perm) => (
            <label key={perm.value} className="settings-checkbox" style={perm.hint ? { alignItems: "flex-start" } : undefined}>
              <input
                type="checkbox"
                checked={value.includes(perm.value)}
                style={perm.hint ? { marginTop: 3 } : undefined}
                onChange={(e) => onChange(e.target.checked ? [...value, perm.value] : value.filter((p) => p !== perm.value))}
              />
              <span>
                {perm.label}
                {perm.hint && <span className="settings-row-desc" style={{ display: "block" }}>{perm.hint}</span>}
              </span>
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}

/** "Mar 4, 2026" */
export function formatDate(value: string | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "Mar 4, 2026, 3:12 PM" */
export function formatDateTime(value: string | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Two letters for an avatar tile: "Jane Doe" → "JD", "jane@x.com" → "JA". */
export function initialsOf(name: string | null | undefined, email?: string): string {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email || "?").slice(0, 2).toUpperCase();
}

/**
 * Title and one-line description above a tab's cards, with the tab's icon and its nav section
 * as an eyebrow on computers. On phones the Settings header and mini-nav are hidden, so this
 * becomes the page's large title (an h1) without the icon.
 */
export function SettingsSectionHead({ title, description }: { title: string; description: ReactNode }) {
  const compact = useIsCompact();
  const pathname = usePathname() ?? "";
  const tab = settingsTabForPath(pathname);
  const Heading = compact ? "h1" : "h2";
  const Icon = tab?.icon;
  return (
    <div className="settings-section-head">
      {Icon && !compact && (
        <span className="settings-section-head__icon" aria-hidden="true">
          <Icon size={18} strokeWidth={1.9} />
        </span>
      )}
      <div className="settings-section-head__text">
        {tab && !compact && <p className="type-eyebrow settings-section-head__eyebrow">{tab.section}</p>}
        <Heading className="type-heading">{title}</Heading>
        <p className="type-subtitle">{description}</p>
      </div>
    </div>
  );
}

/**
 * A bottom sheet (on phones) listing choices, with a check on the current one.
 * Used for the role picker and the audit log's action filter.
 */
export function PickerSheet({
  open,
  onClose,
  title,
  description,
  options,
  value,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  options: { value: string; label: string; hint?: string }[];
  value: string;
  onPick: (value: string) => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} size="sm">
      <div className="ui-list-group__card settings-sheet-list" role="list">
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <button
              key={o.value || "__all"}
              type="button"
              role="listitem"
              aria-current={selected ? "true" : undefined}
              className="ui-list-row ui-list-row--action press"
              onClick={() => onPick(o.value)}
            >
              <span className="ui-list-row__main">
                <span className="ui-list-row__text">
                  <span className="ui-list-row__label">{o.label}</span>
                  {o.hint && <span className="ui-list-row__hint">{o.hint}</span>}
                </span>
                {selected && <Check size={18} className="settings-sheet-check" aria-label="Selected" />}
              </span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}

/**
 * The one "Not available yet" note per tab for features people expect but
 * Noviant does not have. Non-interactive on purpose: no buttons, no toggles.
 */
export function NotAvailableCard({ items, note }: { items: string[]; note?: ReactNode }) {
  return (
    <section className="ui-card settings-card settings-unavailable" aria-label="Not available yet">
      <div className="settings-unavailable__body">
        <span className="settings-row-icon" aria-hidden="true"><Info size={16} /></span>
        <div className="settings-unavailable__text">
          <p className="settings-row-label">Not available yet</p>
          <ul className="settings-unavailable__list">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {note && <p className="settings-row-desc">{note}</p>}
        </div>
      </div>
    </section>
  );
}

/** Explains why a control is read-only for this person. */
export function ReadOnlyNote({ children }: { children: ReactNode }) {
  return (
    <p className="settings-readonly-note">
      <Lock size={14} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Loading placeholder for a tab. */
export function SettingsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="settings-stack" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div className="ui-skeleton" style={{ height: 44, width: 280, maxWidth: "100%" }} />
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="ui-skeleton" style={{ height: 72, borderRadius: 12 }} />
      ))}
    </div>
  );
}

/** Inline error under a form field. Give the input aria-describedby={id}. */
export function FieldError({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return (
    <p id={id} className="settings-field-error" role="alert">
      {message}
    </p>
  );
}

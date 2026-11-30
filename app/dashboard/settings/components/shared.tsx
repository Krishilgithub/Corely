"use client";

import type { ReactNode } from "react";
import { Check, Info, Lock } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { useIsCompact } from "@/lib/mobile";

/**
 * Permission names and plain labels for the browser.
 * Keep in sync with Permissions in lib/rbac.ts (that file imports the
 * database client, so it cannot be imported here). The server checks every
 * value against the real list.
 */
export const PERMISSION_OPTIONS: { value: string; label: string }[] = [
  { value: "memory:read", label: "View memory" },
  { value: "memory:write", label: "Edit memory" },
  { value: "insights:read", label: "View insights" },
  { value: "insights:write", label: "Edit insights" },
  { value: "teams:read", label: "View teams" },
  { value: "teams:manage", label: "Manage teams, members and roles" },
  { value: "sources:read", label: "View sources" },
  { value: "sources:write", label: "Connect and manage sources" },
  { value: "sources:manage", label: "Administer every source (without reading it)" },
  { value: "sources:read_all", label: "Read every source, including private mailboxes" },
  { value: "projects:read", label: "View projects and workflows" },
  { value: "projects:manage", label: "Manage projects and workflows" },
  { value: "members:manage", label: "Invite, deactivate and remove members" },
  { value: "settings:manage", label: "Manage workspace settings, SSO and security" },
  { value: "audit:read", label: "View the audit log" },
  { value: "apikeys:manage", label: "Manage API keys" },
  { value: "billing:manage", label: "Manage billing and plans" },
];

export const MANAGE_MEMBERS = "teams:manage";
/** Sign-in policy: SSO, domains, SCIM, "Require two-factor". */
export const MANAGE_SETTINGS = "settings:manage";

export function permissionLabel(value: string): string {
  return PERMISSION_OPTIONS.find((p) => p.value === value)?.label ?? value;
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
 * Title and one-line description above a tab's cards. On phones the Settings header and
 * mini-nav are hidden, so this becomes the page's large title (an h1).
 */
export function SettingsSectionHead({ title, description }: { title: string; description: ReactNode }) {
  const compact = useIsCompact();
  const Heading = compact ? "h1" : "h2";
  return (
    <div className="settings-section-head">
      <Heading className="type-heading">{title}</Heading>
      <p className="type-subtitle">{description}</p>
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
 * Corely does not have. Non-interactive on purpose: no buttons, no toggles.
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

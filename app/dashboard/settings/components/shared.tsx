"use client";

import type { ReactNode } from "react";
import { Info, Lock } from "lucide-react";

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
  { value: "projects:read", label: "View projects and workflows" },
  { value: "projects:manage", label: "Manage projects and workflows" },
];

export const MANAGE_MEMBERS = "teams:manage";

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

/** Title and one-line description above a tab's cards. */
export function SettingsSectionHead({ title, description }: { title: string; description: ReactNode }) {
  return (
    <div className="settings-section-head">
      <h2 className="type-heading">{title}</h2>
      <p className="type-subtitle">{description}</p>
    </div>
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

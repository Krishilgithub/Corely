"use client";

import type { ReactNode } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Shown when a fetch fails. Never show an empty state for a failed request:
 * "No sources yet" and "We couldn't load your sources" mean different things.
 */
export function ErrorState({
  title = "Something went wrong",
  message,
  onRetry,
  compact = false,
  className,
}: {
  title?: ReactNode;
  message?: ReactNode;
  onRetry?: () => void;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div role="alert" className={cn("ui-error-state", compact && "ui-error-state--compact", className)}>
      <span className="ui-error-state__icon" aria-hidden="true">
        <AlertTriangle size={compact ? 16 : 20} />
      </span>
      <div className="ui-error-state__text">
        <p className="type-heading">{title}</p>
        {message && <p className="type-subtitle">{message}</p>}
      </div>
      {onRetry && (
        <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={onRetry}>
          <RotateCw size={14} /> Try again
        </button>
      )}
    </div>
  );
}

/** Accessible on/off toggle. Use instead of clickable divs styled as switches. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  disabled,
  id,
  className,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  /** Accessible name. Required unless the switch is labelled by a <label htmlFor={id}>. */
  label?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn("ui-switch", checked && "ui-switch--on", className)}
    >
      <span className="ui-switch__thumb" />
    </button>
  );
}

/** "Showing 1–25 of 140" plus Previous / Next. Pages are 1-based. */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  className,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className={cn("ui-pagination", className)} aria-label="Pagination">
      <span className="type-caption">
        Showing {from}–{to} of {total}
      </span>
      <div className="ui-pagination__buttons">
        <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Previous
        </button>
        <button
          type="button"
          className="ui-btn ui-btn--secondary ui-btn--sm"
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </button>
      </div>
    </nav>
  );
}

/** For cursor-style lists: a single "Load more" button that reports its own loading state. */
export function LoadMore({
  hasMore,
  loading,
  onLoadMore,
  label = "Load more",
}: {
  hasMore: boolean;
  loading?: boolean;
  onLoadMore: () => void;
  label?: string;
}) {
  if (!hasMore) return null;
  return (
    <div className="ui-load-more">
      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={onLoadMore} disabled={loading} aria-busy={loading}>
        {loading ? "Loading…" : label}
      </button>
    </div>
  );
}

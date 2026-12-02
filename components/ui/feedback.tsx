"use client";

import type { ReactNode } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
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

/**
 * The page numbers to show: always the first and last page, the current page and its
 * neighbours, and a gap where pages are skipped. 1 … 4 5 6 … 12
 */
export function pageItems(page: number, pageCount: number): Array<number | "gap"> {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const keep = new Set([1, pageCount, page - 1, page, page + 1]);
  // Near either end, show a run of five so the control keeps a steady width.
  if (page <= 4) [2, 3, 4, 5].forEach((n) => keep.add(n));
  if (page >= pageCount - 3) [pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1].forEach((n) => keep.add(n));
  const pages = [...keep].filter((n) => n >= 1 && n <= pageCount).sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  pages.forEach((n, i) => {
    if (i > 0 && n - pages[i - 1] > 1) out.push("gap");
    out.push(n);
  });
  return out;
}

/**
 * Numbered pagination under a list or table (Stripe, Linear): the range on the left, then
 * an optional rows-per-page picker, previous, page numbers and next. Phones show
 * "Page 2 of 5" between previous and next instead of the numbers.
 * Hidden when everything fits on one page at the smallest page size.
 */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  pageSizeOptions,
  onPageSizeChange,
  noun = "results",
  className,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** With onPageSizeChange, shows a rows-per-page picker, e.g. [10, 25, 50]. */
  pageSizeOptions?: number[];
  onPageSizeChange?: (size: number) => void;
  /** What the rows are, for the range text: "1–10 of 42 projects". */
  noun?: string;
  className?: string;
}) {
  const sizes = onPageSizeChange && pageSizeOptions?.length ? pageSizeOptions : null;
  const smallest = sizes ? Math.min(pageSize, ...sizes) : pageSize;
  if (total <= smallest) return null;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const from = (current - 1) * pageSize + 1;
  const to = Math.min(total, current * pageSize);
  const go = (p: number) => {
    if (p >= 1 && p <= pageCount && p !== current) onPageChange(p);
  };
  return (
    <nav className={cn("ui-pagination", className)} aria-label="Pagination">
      <span className="ui-pagination__range" aria-live="polite">
        <strong>
          {from.toLocaleString()}–{to.toLocaleString()}
        </strong>{" "}
        of {total.toLocaleString()} {noun}
      </span>
      <div className="ui-pagination__controls">
        {sizes && (
          <label className="ui-pagination__size">
            <span>Rows per page</span>
            <select value={pageSize} onChange={(e) => onPageSizeChange?.(Number(e.target.value))}>
              {sizes.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
        {pageCount > 1 && (
          <div className="ui-pagination__buttons">
            <button
              type="button"
              className="ui-pagination__btn ui-pagination__step"
              disabled={current <= 1}
              onClick={() => go(current - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <span className="ui-pagination__pages">
              {pageItems(current, pageCount).map((item, i) =>
                item === "gap" ? (
                  <span key={`gap-${i}`} className="ui-pagination__gap" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    className={cn("ui-pagination__btn", item === current && "is-current")}
                    aria-current={item === current ? "page" : undefined}
                    aria-label={`Page ${item}`}
                    onClick={() => go(item)}
                  >
                    {item}
                  </button>
                )
              )}
            </span>
            <span className="ui-pagination__compact" aria-hidden="true">
              Page {current} of {pageCount}
            </span>
            <button
              type="button"
              className="ui-pagination__btn ui-pagination__step"
              disabled={current >= pageCount}
              onClick={() => go(current + 1)}
              aria-label="Next page"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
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

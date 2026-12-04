"use client";

import { useEffect, useMemo, useState } from "react";

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

/**
 * Client-side paging for a list that is already loaded in full. Returns the rows for the
 * current page and the props for <Pagination />. The page goes back to 1 when `resetKey`
 * changes (search or filters) and is clamped when rows are removed, so a delete on the last
 * page never leaves an empty page behind.
 */
export function usePagedList<T>(
  items: T[],
  { pageSize: initialSize = 10, resetKey = "", pageSizeOptions = PAGE_SIZE_OPTIONS }: { pageSize?: number; resetKey?: string; pageSizeOptions?: number[] } = {}
) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialSize);

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, pageCount);
  const pageRows = useMemo(() => items.slice((current - 1) * pageSize, current * pageSize), [items, current, pageSize]);

  return {
    page: current,
    pageSize,
    pageRows,
    setPage,
    pagination: {
      page: current,
      pageSize,
      total,
      onPageChange: setPage,
      pageSizeOptions,
      onPageSizeChange: (size: number) => {
        setPageSize(size);
        setPage(1);
      },
    },
  };
}

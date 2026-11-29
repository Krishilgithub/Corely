"use client";

import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  ColumnDef,
  getSortedRowModel,
  SortingState,
} from "@tanstack/react-table";
import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import "./DataTable.css";

interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
}

export function DataTable<TData, TValue>({
  columns,
  data,
}: DataTableProps<TData, TValue>) {
  const [sorting, setSorting] = useState<SortingState>([]);

  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    onSortingChange: setSorting,
    getSortedRowModel: getSortedRowModel(),
    state: {
      sorting,
    },
  });

  return (
    <div className="dt-container ui-table-wrap">
      <table className="dt-table ui-table">
        <thead className="dt-header">
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id} className="dt-header-row">
              {headerGroup.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const label = header.isPlaceholder
                  ? null
                  : flexRender(header.column.columnDef.header, header.getContext());
                const icon =
                  sorted === "asc" ? (
                    <ChevronUp size={14} className="dt-sort-icon" aria-hidden="true" />
                  ) : sorted === "desc" ? (
                    <ChevronDown size={14} className="dt-sort-icon" aria-hidden="true" />
                  ) : null;
                return (
                  <th
                    key={header.id}
                    className="dt-header-cell"
                    colSpan={header.colSpan}
                    scope="col"
                    // Screen readers announce the current sort on the column header.
                    aria-sort={canSort ? (sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none") : undefined}
                    style={{ width: header.getSize() }}
                  >
                    {header.isPlaceholder ? null : canSort ? (
                      <button
                        type="button"
                        className="dt-header-content dt-sort-btn"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        {label}
                        {icon}
                      </button>
                    ) : (
                      <div className="dt-header-content">
                        {label}
                        {icon}
                      </div>
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody className="dt-body">
          {table.getRowModel().rows?.length ? (
            table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                data-state={row.getIsSelected() && "selected"}
                className="dt-row"
              >
                {row.getVisibleCells().map((cell) => (
                  <td
                    key={cell.id}
                    className="dt-cell"
                    style={{ width: cell.column.getSize() }}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns.length} className="dt-empty">
                No results.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pagination, pageItems } from "./feedback";

describe("pageItems", () => {
  it("lists every page when there are seven or fewer", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the first, last, current and neighbouring pages with gaps between", () => {
    expect(pageItems(6, 12)).toEqual([1, "gap", 5, 6, 7, "gap", 12]);
  });

  it("shows a run of five near either end", () => {
    expect(pageItems(1, 12)).toEqual([1, 2, 3, 4, 5, "gap", 12]);
    expect(pageItems(4, 12)).toEqual([1, 2, 3, 4, 5, "gap", 12]);
    expect(pageItems(12, 12)).toEqual([1, "gap", 8, 9, 10, 11, 12]);
  });
});

const render = (props: Parameters<typeof Pagination>[0]) => renderToStaticMarkup(createElement(Pagination, props));
const noop = () => {};

describe("Pagination", () => {
  it("renders nothing when everything fits on one page", () => {
    expect(render({ page: 1, pageSize: 10, total: 10, onPageChange: noop })).toBe("");
  });

  it("shows the range, marks the current page and disables previous on the first page", () => {
    const html = render({ page: 1, pageSize: 10, total: 42, onPageChange: noop, noun: "projects" });
    expect(html).toContain("<strong>1–10</strong> of 42 projects");
    expect(html).toContain('aria-current="page" aria-label="Page 1"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Previous page"/);
    expect(html).toContain('aria-label="Page 5"');
  });

  it("clamps a page past the end and offers a rows-per-page picker", () => {
    const html = render({ page: 9, pageSize: 25, total: 30, onPageChange: noop, pageSizeOptions: [10, 25], onPageSizeChange: noop });
    expect(html).toContain("<strong>26–30</strong> of 30 results");
    expect(html).toContain("Rows per page");
    // At the smallest size (10) 30 rows need paging, so the control stays visible at 25 too.
    expect(render({ page: 1, pageSize: 25, total: 8, onPageChange: noop, pageSizeOptions: [10, 25], onPageSizeChange: noop })).toBe("");
  });
});

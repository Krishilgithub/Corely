import { describe, expect, it } from "vitest";
import { countUpDisplay, formatKey, skeletonLineWidths, skeletonRadius, spotlightPoint } from "./fx-utils";

describe("countUpDisplay", () => {
  it("counts whole numbers in whole steps", () => {
    expect(countUpDisplay(33.6)).toBe(34);
    expect(countUpDisplay(33.4, { notation: "compact" })).toBe(33);
  });
  it("keeps decimals for fractions and percentages", () => {
    expect(countUpDisplay(0.416, { style: "percent" })).toBe(0.416);
    expect(countUpDisplay(1.25, { maximumFractionDigits: 2 })).toBe(1.25);
  });
});

describe("formatKey", () => {
  it("is stable for equal options and differs for different ones", () => {
    expect(formatKey("en-US", { style: "percent" })).toBe(formatKey("en-US", { style: "percent" }));
    expect(formatKey(undefined, undefined)).toBe("|{}");
    expect(formatKey("en-US", { style: "percent" })).not.toBe(formatKey("de-DE", { style: "percent" }));
  });
});

describe("spotlightPoint", () => {
  it("returns the pointer position relative to the element, in whole px", () => {
    expect(spotlightPoint({ left: 100, top: 40 }, 160.4, 90.6)).toEqual({ x: "60px", y: "51px" });
  });
});

describe("skeleton helpers", () => {
  it("maps 'full' to a pill radius and passes other values through", () => {
    expect(skeletonRadius("full")).toBe(9999);
    expect(skeletonRadius(12)).toBe(12);
    expect(skeletonRadius("50%")).toBe("50%");
  });
  it("makes the last of several lines shorter", () => {
    expect(skeletonLineWidths(3)).toEqual(["100%", "100%", "62%"]);
    expect(skeletonLineWidths(1)).toEqual(["100%"]);
    expect(skeletonLineWidths(0)).toEqual([]);
  });
});

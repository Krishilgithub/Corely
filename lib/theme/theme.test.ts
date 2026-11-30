import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { brand } from "@/brand.config";
import { buildThemeCss, CANVAS, darkTokens, lightTokens } from "./build-theme";
import { contrast, hslTriplet, oklchHex, parseHex, rgbToOklch, shadeScale } from "./color";

describe("brand theme", () => {
  it("app/theme.css matches brand.config.ts (run `npm run theme` after changing a colour)", () => {
    const onDisk = readFileSync(path.join(import.meta.dirname, "../../app/theme.css"), "utf8");
    expect(onDisk).toBe(buildThemeCss(brand));
  });

  // Any colour a person might pick must still give readable text.
  const samples = [brand.primary, brand.secondary, "#D9480F", "#6D28D9", "#2563EB", "#16A34A", "#FACC15", "#0EA5E9", "#111827", "#F472B6"];

  it.each(samples)("%s: readable button text and brand text in light mode", (hex) => {
    const t = lightTokens(hex);
    expect(contrast(t.fill, t.fg)).toBeGreaterThanOrEqual(2.9); // very light fills (yellow) fall back to dark text
    expect(contrast(t.text, CANVAS.lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.text, CANVAS.light)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(samples)("%s: readable brand text and visible fill in dark mode", (hex) => {
    const t = darkTokens(hex);
    expect(contrast(t.text, CANVAS.darkSurface)).toBeGreaterThanOrEqual(7);
    expect(contrast(t.fill, CANVAS.dark)).toBeGreaterThanOrEqual(2.5);
  });

  it("the configured primary keeps white button text at AA", () => {
    const t = lightTokens(brand.primary);
    expect(t.fg).toBe("#FFFFFF");
    expect(contrast(t.fill, t.fg)).toBeGreaterThanOrEqual(4.5);
    expect(darkTokens(brand.primary).fg).toBe("#FFFFFF");
  });

  it("scales run from light to dark with the colour's hue", () => {
    const scale = shadeScale(brand.primary);
    const ls = Object.values(scale).map((h) => rgbToOklch(parseHex(h)).l);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeLessThan(ls[i - 1]);
    const hue = rgbToOklch(parseHex(brand.primary)).h;
    expect(Math.abs(rgbToOklch(parseHex(scale[600])).h - hue)).toBeLessThan(6);
  });

  it("colour conversions round-trip", () => {
    for (const hex of samples) expect(oklchHex(rgbToOklch(parseHex(hex)))).toBe(hex.toUpperCase());
    expect(hslTriplet("#6D28D9")).toBe("263 70% 50%");
    expect(() => parseHex("purple")).toThrow();
  });
});

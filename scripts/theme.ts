/**
 * Brand colour utility.
 *
 *   npm run theme                                               # regenerate from brand.config.ts
 *   npm run theme -- --primary "#6D28D9" --secondary "#0EA5E9"  # change one or both colours, then regenerate
 *   npm run theme -- --no-icons                                 # CSS only (skip redrawing the PNG icons)
 *
 * Writes app/theme.css (all shades and light/dark tokens, contrast-checked) and redraws the logo mark as
 * public/logo.png, public/icon-192.png, public/icon-512.png, public/icon-maskable.png and app/icon.png.
 * Icons are rendered with the preinstalled Playwright Chromium; if it is not available the CSS is still written.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brand as configured } from "../brand.config";
import { buildThemeCss, lightTokens } from "../lib/theme/build-theme";
import { contrast, parseHex, shadeScale } from "../lib/theme/color";

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function normalise(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  parseHex(hex); // throws on bad input
  const h = hex.trim().replace(/^#?/, "#").toUpperCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

const brand = { primary: normalise(arg("primary"), configured.primary), secondary: normalise(arg("secondary"), configured.secondary) };

// 1. Keep brand.config.ts as the source of truth.
if (brand.primary !== configured.primary || brand.secondary !== configured.secondary) {
  const file = path.join(root, "brand.config.ts");
  const src = readFileSync(file, "utf8")
    .replace(/primary: "#[0-9A-Fa-f]{3,6}"/, `primary: "${brand.primary}"`)
    .replace(/secondary: "#[0-9A-Fa-f]{3,6}"/, `secondary: "${brand.secondary}"`);
  writeFileSync(file, src);
  console.log(`brand.config.ts: primary ${brand.primary}, secondary ${brand.secondary}`);
}

// 2. CSS variables.
writeFileSync(path.join(root, "app/theme.css"), buildThemeCss(brand));
const t = lightTokens(brand.primary);
console.log(`app/theme.css written (button text ${contrast(t.fill, t.fg).toFixed(1)}:1, primary text on white ${contrast(t.text, "#FFFFFF").toFixed(1)}:1)`);

// 3. Icons.
const MARK = [
  ["M13.55 3.34 A7.25 7.25 0 0 0 8.51 0.77 L8.29 3.91 A4.1 4.1 0 0 1 11.14 5.36 Z", "a"],
  ["M7.49 0.77 A7.25 7.25 0 0 0 0.77 7.49 L3.91 7.71 A4.1 4.1 0 0 1 7.71 3.91 Z", "a"],
  ["M0.77 8.51 A7.25 7.25 0 0 0 7.49 15.23 L7.71 12.09 A4.1 4.1 0 0 1 3.91 8.29 Z", "b"],
  ["M8.51 15.23 A7.25 7.25 0 0 0 13.55 12.66 L11.14 10.64 A4.1 4.1 0 0 1 8.29 12.09 Z", "b"],
] as const;

function iconSvg(opts: { size: number; bg?: string; radius?: number; markScale: number; a: string; b: string }): string {
  const { size, bg, radius = 0, markScale, a, b } = opts;
  const mark = size * markScale;
  const offset = (size - mark) / 2;
  const paths = MARK.map(([d, tone]) => `<path d="${d}" fill="${tone === "a" ? a : b}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${
    bg ? `<rect width="${size}" height="${size}" rx="${radius}" fill="${bg}"/>` : ""
  }<g transform="translate(${offset} ${offset}) scale(${mark / 16})">${paths}</g></svg>`;
}

async function drawIcons() {
  if (args.includes("--no-icons")) return;
  // Minimal shape of Playwright's API (it is preinstalled globally, not a project dependency).
  type Page = {
    setViewportSize(size: { width: number; height: number }): Promise<void>;
    setContent(html: string): Promise<void>;
    locator(selector: string): { screenshot(opts: { path: string; omitBackground: boolean }): Promise<unknown> };
  };
  type Chromium = { launch(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }> };
  let chromium: Chromium;
  try {
    // require (not import()) so NODE_PATH finds the preinstalled Playwright outside node_modules.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ({ chromium } = require("playwright") as { chromium: Chromium });
  } catch {
    console.warn("Playwright not available: icons not redrawn (CSS is up to date).");
    return;
  }
  const scale = shadeScale(brand.primary);
  const fill = lightTokens(brand.primary).fill;
  const onFill = { a: "#FFFFFF", b: "rgba(255,255,255,0.72)" };
  const plain = { a: scale[400], b: scale[700] };
  const icons: Array<[string, string]> = [
    ["public/logo.png", iconSvg({ size: 512, markScale: 0.9, ...plain })],
    ["app/icon.png", iconSvg({ size: 256, markScale: 0.9, ...plain })],
    ["public/icon-192.png", iconSvg({ size: 192, bg: fill, radius: 42, markScale: 0.6, ...onFill })],
    ["public/icon-512.png", iconSvg({ size: 512, bg: fill, radius: 112, markScale: 0.6, ...onFill })],
    // Maskable: full bleed, mark inside the 80% safe zone.
    ["public/icon-maskable.png", iconSvg({ size: 512, bg: fill, markScale: 0.5, ...onFill })],
  ];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [file, svg] of icons) {
      const size = Number(/width="(\d+)"/.exec(svg)![1]);
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
      await page.locator("svg").screenshot({ path: path.join(root, file), omitBackground: true });
      console.log(`${file} drawn`);
    }
  } finally {
    await browser.close();
  }
}

drawIcons().catch((err) => {
  console.error("Icons not redrawn:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

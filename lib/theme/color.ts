/**
 * Colour maths for the brand theme generator (scripts/theme.ts). No dependencies.
 *
 * Shades are built in OKLCH, which keeps the hue steady and lightness perceptually even from 50 to 950, and are
 * mapped into the sRGB gamut by lowering chroma. Text colours are checked against WCAG 2 contrast ratios.
 */

export type Rgb = { r: number; g: number; b: number }; // 0..1
export type Oklch = { l: number; c: number; h: number }; // l 0..1, h degrees

export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a hex colour: ${hex}`);
  const s = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return { r: parseInt(s.slice(0, 2), 16) / 255, g: parseInt(s.slice(2, 4), 16) / 255, b: parseInt(s.slice(4, 6), 16) / 255 };
}

export function toHex({ r, g, b }: Rgb): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function rgbToOklch(rgb: Rgb): Oklch {
  const r = toLinear(rgb.r), g = toLinear(rgb.g), b = toLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.hypot(A, B), h: h < 0 ? h + 360 : h };
}

/** OKLCH to sRGB, unclamped (components may fall outside 0..1 when out of gamut). */
function oklchToRgbRaw({ l: L, c, h }: Oklch): Rgb {
  const A = c * Math.cos((h * Math.PI) / 180), B = c * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

const inGamut = ({ r, g, b }: Rgb) => [r, g, b].every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** OKLCH to sRGB, lowering chroma until the colour fits the sRGB gamut. */
export function oklchToRgb(color: Oklch): Rgb {
  let lo = 0, hi = color.c;
  if (inGamut(oklchToRgbRaw(color))) return oklchToRgbRaw(color);
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklchToRgbRaw({ ...color, c: mid }))) lo = mid;
    else hi = mid;
  }
  return oklchToRgbRaw({ ...color, c: lo });
}

export const oklchHex = (color: Oklch) => toHex(oklchToRgb(color));

export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio between two colours (1..21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Moves the colour's OKLCH lightness in `step` increments until it reaches `ratio` against `bg`. */
export function ensureContrast(hex: string, bg: string, ratio: number, direction: "darker" | "lighter"): string {
  const base = rgbToOklch(parseHex(hex));
  let out = hex;
  for (let l = base.l; contrast(out, bg) < ratio && l > 0.02 && l < 0.99; ) {
    l += direction === "darker" ? -0.01 : 0.01;
    out = oklchHex({ ...base, l });
  }
  return out;
}

export const SHADE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const SHADE_L = [0.975, 0.943, 0.89, 0.815, 0.725, 0.635, 0.555, 0.485, 0.415, 0.355, 0.265];
const SHADE_C = [0.14, 0.26, 0.45, 0.68, 0.88, 1, 1, 0.94, 0.84, 0.7, 0.55];

/** A 50..950 scale with the colour's hue. Chroma follows the colour's own saturation. */
export function shadeScale(hex: string): Record<(typeof SHADE_STEPS)[number], string> {
  const { c, h } = rgbToOklch(parseHex(hex));
  // Near-grey inputs keep a little tint; vivid inputs are capped so the light steps don't glow.
  const chroma = Math.min(Math.max(c, 0.02), 0.26);
  return Object.fromEntries(SHADE_STEPS.map((step, i) => [step, oklchHex({ l: SHADE_L[i], c: chroma * SHADE_C[i], h })])) as Record<
    (typeof SHADE_STEPS)[number],
    string
  >;
}

/** Lighter or darker in OKLCH; chroma eases off a little so a darker shade doesn't clip into neon. */
export function shiftLightness(hex: string, delta: number): string {
  const o = rgbToOklch(parseHex(hex));
  return oklchHex({ ...o, l: Math.min(0.99, Math.max(0.02, o.l + delta)), c: o.c * (delta < 0 ? 0.9 : 1) });
}

export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

/** "H S% L%" for shadcn/Tailwind tokens that are written as hsl(var(--primary)). */
export function hslTriplet(hex: string): string {
  const { r, g, b } = parseHex(hex);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

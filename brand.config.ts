/**
 * Noviant brand colours: the ONE place to change them.
 *
 * Change a colour, then run:
 *
 *   npm run theme                                        # regenerate from this file
 *   npm run theme -- --primary "#6D28D9" --secondary "#0EA5E9"   # or set them from the command line
 *
 * That rewrites `app/theme.css` (every shade, hover, text, tint and dark-mode variant, contrast-checked) and
 * redraws the app icons in /public and app/icon.png. Everything in the UI reads those CSS variables; server-side
 * HTML (emails, the WhatsApp connect page, the web app manifest) imports `brand` from here directly.
 * A test (lib/theme/theme.test.ts) fails if app/theme.css is out of date with this file.
 *
 * - primary:   buttons, links, active navigation, focus rings, key numbers, the logo.
 * - secondary: the second stop of brand gradients, glows and backgrounds, and the second chart series.
 *              Used sparingly next to the primary; it never carries text on its own.
 */
export const brand = {
  primary: "#6D28D9",
  secondary: "#0EA5E9",
} as const;

export type Brand = { primary: string; secondary: string };

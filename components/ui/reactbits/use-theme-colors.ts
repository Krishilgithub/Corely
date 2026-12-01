"use client";

import { useEffect, useState } from "react";

/**
 * Reads design-token colors (e.g. "--text-primary") as plain color strings, for React Bits
 * components that paint on a canvas or blend colors in JS and so can't take `var(--…)`.
 * Re-reads when the theme changes (the `class`, `style` or `data-theme` of <html>).
 * Returns the fallbacks until mounted, so server and first client render match.
 */
export function useThemeColors<T extends Record<string, string>>(tokens: T, fallbacks: Record<keyof T, string>): Record<keyof T, string> {
  const [colors, setColors] = useState<Record<keyof T, string>>(fallbacks);
  const key = JSON.stringify(tokens);

  useEffect(() => {
    const root = document.documentElement;
    const read = () => {
      const style = getComputedStyle(root);
      const next = {} as Record<keyof T, string>;
      for (const name of Object.keys(tokens) as (keyof T)[]) {
        next[name] = style.getPropertyValue(tokens[name]).trim() || fallbacks[name];
      }
      setColors((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands in for the tokens object
  }, [key]);

  return colors;
}

/** True when the <html> element is in dark mode. */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setDark(root.classList.contains("dark"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

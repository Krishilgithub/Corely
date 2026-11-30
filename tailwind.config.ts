import type { Config } from "tailwindcss";
import type { PluginAPI } from "tailwindcss/types/config";
import tailwindAnimate from "tailwindcss-animate";
import typography from "@tailwindcss/typography";
// @ts-expect-error - No types for this internal Tailwind utility
import flattenColorPalette from "tailwindcss/lib/util/flattenColorPalette";

// Plugin to add each Tailwind color as a global CSS variable, e.g. var(--gray-200).
function addVariablesForColors({ addBase, theme }: Pick<PluginAPI, "addBase" | "theme">) {
  const allColors = flattenColorPalette(theme("colors"));
  const newVars: Record<string, string> = Object.fromEntries(
    Object.entries(allColors as Record<string, string>).map(([key, val]) => [`--${key}`, val])
  );

  addBase({
    ":root": newVars,
  });
}

const config: Config = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./modules/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ["var(--font-geist-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-geist-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      fontSize: {
        title: ["28px", { lineHeight: "34px", letterSpacing: "-0.02em" }],
        heading: ["16px", { lineHeight: "22px", letterSpacing: "-0.01em" }],
        body: ["14px", { lineHeight: "20px" }],
        caption: ["12px", { lineHeight: "16px", letterSpacing: "0.01em" }],
        metric: ["28px", { lineHeight: "32px", letterSpacing: "-0.02em" }],
        section: ["15px", { lineHeight: "22px", letterSpacing: "-0.01em" }],
        meta: ["12.5px", { lineHeight: "18px" }],
      },
      boxShadow: {
        "2xs": "0 1px 0 0 rgb(0 0 0 / 0.05)",
        "3xs": "0 1px 0 0 rgb(0 0 0 / 0.03)",
        // Wave 5 token scale (app/globals.css), theme-aware: shadow-elev-sm … shadow-elev-lg
        "elev-xs": "var(--shadow-xs)",
        "elev-sm": "var(--shadow-sm)",
        "elev-md": "var(--shadow-md)",
        "elev-lg": "var(--shadow-lg)",
      },
      scale: {
        "98": "0.98",
      },
      colors: {
        canvas: "var(--canvas)",
        surface: {
          DEFAULT: "var(--surface)",
          secondary: "var(--surface-secondary)",
          hover: "var(--surface-hover)",
          raised: "var(--surface-raised)",
          sunken: "var(--surface-sunken)",
        },
        "text-primary": "var(--text-primary)",
        "text-secondary": "var(--text-secondary)",
        "text-tertiary": "var(--text-tertiary)",
        "text-disabled": "var(--text-disabled)",
        "text-inverse": "var(--text-inverse)",
        hairline: { DEFAULT: "var(--hairline)", soft: "var(--hairline-soft)" },
        "border-strong": "var(--border-strong)",
        divider: "var(--divider)",
        "icon-primary": "var(--icon-primary)",
        "icon-secondary": "var(--icon-secondary)",
        "icon-disabled": "var(--icon-disabled)",
        "accent-fill": "var(--accent-fill)",
        "accent-fg": "var(--accent-fg)",
        "accent-fill-hover": "var(--accent-fill-hover)",
        "accent-soft": "var(--accent-soft)",
        "accent-text": "var(--accent-text)",
        "accent-border": "var(--accent-border)",
        success: { DEFAULT: "var(--success)", soft: "var(--success-soft)" },
        warning: { DEFAULT: "var(--warning)", soft: "var(--warning-soft)" },
        error: { DEFAULT: "var(--error)", soft: "var(--error-soft)" },
        info: { DEFAULT: "var(--info)", soft: "var(--info-soft)" },
        "focus-ring": "var(--focus-ring)",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        card: "var(--radius-lg)",
        hero: "var(--radius-xl)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        shimmer: {
          from: {
            backgroundPosition: "0 0",
          },
          to: {
            backgroundPosition: "-200% 0",
          },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        shimmer: "shimmer 2s linear infinite",
      },
    },
  },
  plugins: [
    tailwindAnimate,
    typography,
    addVariablesForColors,
  ],
};
export default config;

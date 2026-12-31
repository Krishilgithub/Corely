import type { NextConfig } from "next";
import { appUrl } from "./lib/app-url";
import { renameRedirects } from "./lib/rename-redirects";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content Security Policy. Everything Noviant's pages load comes from this origin:
 * fonts are self-hosted by next/font, connectors are called from the server, and
 * OAuth sign-in is a full-page redirect (not a fetch or a frame).
 *
 * - script-src needs 'unsafe-inline' for the theme boot script in app/layout.tsx and
 *   the inline scripts Next.js streams with each page (a nonce would force every page
 *   to render dynamically). Dev also needs 'unsafe-eval' for React Refresh.
 * - img-src allows https: for profile pictures and logos hosted elsewhere.
 * - frame-ancestors 'none' stops other sites framing Noviant (clickjacking).
 * When adding a third-party script, frame or API called from the browser (e.g. Stripe.js),
 * add its host to the matching directive here.
 */
// Cloudflare Turnstile (lib/captcha.ts): its script, iframe and API calls come from this host. Allowed only
// when the site key is set at build time (the widget is only shown then).
const turnstile = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ? " https://challenges.cloudflare.com" : "";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}${turnstile}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}${turnstile}`,
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  `frame-src 'self'${turnstile}`,
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // HSTS only where the site is served over HTTPS; on localhost it would pin http dev hosts.
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (Vercel ignores this).
  output: "standalone",
  poweredByHeader: false,
  // Back/forward and repeat visits within these windows reuse the page the browser already has
  // (each page still fetches its data on mount, so nothing shown is older than that fetch).
  experimental: { staleTimes: { dynamic: 30, static: 300 } },
  async redirects() {
    return renameRedirects(appUrl());
  },
  async headers() {
    // Logos and app icons change only when the brand changes (npm run theme): let browsers keep them
    // for a day and refresh in the background for a week. /_next/static is already immutable.
    const longLived = [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }];
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/logos/:file*", headers: longLived },
      { source: "/:icon(icon-192.png|icon-512.png|icon-maskable.png|logo.png)", headers: longLived },
    ];
  },
};

export default nextConfig;

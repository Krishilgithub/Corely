import { DEFAULT_APP_URL } from "./app-url";

/**
 * Redirects that keep old links working after the product was renamed from Corely to Noviant.
 *
 * - /dashboard/ask-corely is now /dashboard/ask. Saved notifications, insights and chat links hold the old path.
 * - Once the app URL is the new domain, pages on the old addresses go to it, so a connector's OAuth callback
 *   finds the session cookie. Only pages: /api stays reachable on the old addresses, because webhooks and
 *   callbacks registered with Slack, GitHub, Stripe and others still point there.
 */
const OLD_HOSTS = ["corely.krishilagrawal.dev", "corely-khaki.vercel.app"];

export function renameRedirects(appUrl: string) {
  const moved = new URL(appUrl).hostname === new URL(DEFAULT_APP_URL).hostname;
  const movePages = (moved ? OLD_HOSTS : []).map((value) => ({
    source: "/:path((?!api/|_next/).*)",
    has: [{ type: "host" as const, value }],
    destination: `${appUrl}/:path`,
    permanent: false,
  }));
  return [...movePages, { source: "/dashboard/ask-corely", destination: "/dashboard/ask", permanent: true }];
}

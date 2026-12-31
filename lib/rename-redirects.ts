/**
 * Redirects that keep old links working after the product was renamed from Corely to Noviant.
 *
 * - /dashboard/ask-corely is now /dashboard/ask. Saved notifications, insights and chat links hold the old path.
 * - Pages on the old domain go to the new one, so a connector's OAuth callback finds the session cookie.
 *   Only pages: /api stays reachable on the old domain, because webhooks and callbacks registered with
 *   Slack, GitHub, Stripe and others still point there. Nothing redirects while the app URL is the old domain.
 */
const OLD_HOST = "corely.krishilagrawal.dev";

export function renameRedirects(appUrl: string) {
  const movePages =
    new URL(appUrl).hostname === OLD_HOST
      ? []
      : [
          {
            source: "/:path((?!api/|_next/).*)",
            has: [{ type: "host" as const, value: OLD_HOST }],
            destination: `${appUrl}/:path`,
            permanent: false,
          },
        ];
  return [...movePages, { source: "/dashboard/ask-corely", destination: "/dashboard/ask", permanent: true }];
}

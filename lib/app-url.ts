/**
 * Public base URL of the Noviant app, without a trailing slash. Used for links in
 * emails, OAuth redirect URIs, webhooks and anything else that must point back here.
 * Set NEXT_PUBLIC_APP_URL per environment; production is https://noviant.krishilagrawal.dev.
 */
export const DEFAULT_APP_URL = "https://noviant.krishilagrawal.dev";

export function appUrl(path = ""): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL).replace(/\/+$/, "");
  if (!path) return base;
  return `${base}${path.startsWith("/") ? "" : "/"}${path}`;
}

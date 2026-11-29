/**
 * Validates a `next` redirect parameter (e.g. /login?next=/dashboard/sources).
 * Pure and dependency-free, so the browser (auth-context) and middleware share it.
 */

/**
 * A `next` redirect target that is safe to follow: a path on this site only.
 * Rejects absolute URLs, protocol-relative `//host`, backslash tricks and
 * control characters. Returns null when unsafe.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || typeof next !== "string" || next.length > 2048) return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  if (/[\u0000-\u001f\\]/.test(next)) return null;
  try {
    const base = "http://corely.local";
    const url = new URL(next, base);
    if (url.origin !== base) return null;
    if (url.pathname === "/login" || url.pathname.startsWith("/api/")) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

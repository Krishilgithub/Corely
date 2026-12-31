/** Internal links the answer renderer turns into citation chips. */
export const CITE_PREFIX = "#source-";

/**
 * Filters every URL in a Noviant answer before it reaches the DOM (react-markdown's urlTransform).
 * Model output is untrusted:
 * - `src` (images) is always dropped, so nothing is fetched even if a renderer changes;
 * - `href` keeps only citation anchors (#source-N) and http(s) links.
 * Anything else (javascript:, data:, mailto:, relative paths) loses its URL and renders as text.
 */
export function answerUrlTransform(url: string, key: string): string | null {
  if (key !== "href") return null;
  if (/^#source-\d+$/.test(url)) return url;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

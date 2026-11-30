/**
 * Query analysis for keyword retrieval: exact identifiers that embeddings
 * handle badly (ticket keys like PLAT-412, file names, error codes, hashes,
 * quoted phrases) are matched with ILIKE on a pg_trgm index.
 */

const MAX_IDENTIFIERS = 6;

const IDENTIFIER_PATTERNS: RegExp[] = [
  // Quoted phrases: "rate limit exceeded", 'foo bar', “smart quotes”
  // (single quotes only around whole words, so "what's the team's plan" is not a phrase)
  /"([^"\n]{3,80})"|“([^”\n]{3,80})”|(?:^|\s)'([^'\n]{3,80})'(?=$|\s|[.,;:?!])/g,
  // Ticket and issue keys: PLAT-412, ATL-7, #1234 (as "#1234" only when 3+ digits)
  /\b([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})\b/g,
  /(#\d{3,7})\b/g,
  // snake_case / kebab-case / dotted identifiers and file names: user_id, rate-limiter, config.prod.ts, v2.3.1
  /\b([A-Za-z0-9]+(?:[_.][A-Za-z0-9]+)+)\b/g,
  /\b([a-z][a-z0-9]*(?:-[a-z0-9]+){2,})\b/g,
  // camelCase code identifiers: getVisibleSourceIds (PascalCase brand names like "GitHub" are left to FTS)
  /\b([a-z]+[A-Z][A-Za-z0-9]*)\b/g,
  // ALLCAPS codes with digits or underscores: ERR_CONN_RESET, E1234, HTTP429
  /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z]{1,6}\d{2,})\b/g,
  // Git hashes
  /\b([0-9a-f]{7,40})\b/g,
];

/** Plain words that look like identifiers but are just prose ("e.g", "i.e"). */
const IGNORE = new Set(["e.g", "i.e", "etc", "a.m", "p.m", "u.s"]);

/** Exact-match terms found in the query, longest first, at most six. */
export function extractIdentifiers(query: string): string[] {
  const found = new Map<string, string>();
  for (const re of IDENTIFIER_PATTERNS) {
    re.lastIndex = 0;
    for (const m of query.matchAll(re)) {
      const value = (m.slice(1).find(Boolean) ?? "").trim();
      if (value.length < 3) continue;
      if (/^[0-9a-f]{7,40}$/.test(value) && !/\d/.test(value)) continue; // all-letter "hex" is a word
      if (/^\d+(\.\d+)?$/.test(value)) continue; // plain numbers
      const key = value.toLowerCase();
      if (IGNORE.has(key) || found.has(key)) continue;
      found.set(key, value);
    }
  }
  return [...found.values()].sort((a, b) => b.length - a.length).slice(0, MAX_IDENTIFIERS);
}

/** `%term%` for ILIKE with %, _ and \ escaped (Postgres' default escape is backslash). */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Trims and caps a query for SQL full-text parsing. */
export function normaliseQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().slice(0, 1000);
}

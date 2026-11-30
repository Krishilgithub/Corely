// Which connected tool a suggested Home question is about, so its chip can show that tool's logo.
// Suggestions come from dashboard-data.ts (QUESTIONS_BY_SOURCE + generic ones); a generic
// question returns null and gets a neutral icon.
const SOURCE_WORDS: Array<[RegExp, string]> = [
  [/\bgithub\b/i, "github"],
  [/\bslack\b/i, "slack"],
  [/\bnotion\b/i, "notion"],
  [/\bgoogle drive\b/i, "google_drive"],
  [/\bgmail\b|\bemails?\b/i, "gmail"],
  [/\blinear\b/i, "linear"],
];

export function suggestionSource(question: string): string | null {
  for (const [re, type] of SOURCE_WORDS) if (re.test(question)) return type;
  return null;
}

// "Monday, 30 November" in the viewer's locale. Rendered after mount (it depends on their clock).
export function formatHomeDate(d: Date, locale?: string): string {
  return d.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
}

/**
 * Personal digest preferences, stored in User.preferences.digest (client-safe: the Profile section
 * imports the types and defaults).
 *
 *   frequency  weekly (Mondays) | daily | off
 *   sections   which parts to include
 *   lastSent   per workspace: ISO time of the last digest, so the next one covers what is new since
 */

export const DIGEST_FREQUENCIES = ["weekly", "daily", "off"] as const;
export type DigestFrequency = (typeof DIGEST_FREQUENCIES)[number];

export const DIGEST_SECTIONS = ["decisions", "risks", "staleDocs", "questions", "automations"] as const;
export type DigestSection = (typeof DIGEST_SECTIONS)[number];

export const DIGEST_SECTION_LABELS: Record<DigestSection, { label: string; hint: string }> = {
  decisions: { label: "New decisions", hint: "Decisions recorded since your last digest" },
  risks: { label: "Open risks and blockers", hint: "Risks in memory and open insights" },
  staleDocs: { label: "Stale documents you own", hint: "Documents in your sources that answers cite but nobody updated" },
  questions: { label: "Unanswered questions", hint: "Open questions, and your questions Noviant couldn't answer" },
  automations: { label: "Your automations", hint: "Time your workflows saved, and any that failed" },
};

export interface DigestPreferences {
  frequency: DigestFrequency;
  sections: Record<DigestSection, boolean>;
  lastSent: Record<string, string>;
}

export const DEFAULT_DIGEST_PREFERENCES: DigestPreferences = {
  frequency: "weekly",
  sections: { decisions: true, risks: true, staleDocs: true, questions: true, automations: true },
  lastSent: {},
};

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Reads User.preferences (the whole object) into digest preferences, filling defaults. */
export function readDigestPreferences(preferences: unknown): DigestPreferences {
  const raw = obj(obj(preferences).digest);
  const frequency = DIGEST_FREQUENCIES.includes(raw.frequency as DigestFrequency) ? (raw.frequency as DigestFrequency) : DEFAULT_DIGEST_PREFERENCES.frequency;
  const s = obj(raw.sections);
  const sections = Object.fromEntries(
    DIGEST_SECTIONS.map((k) => [k, typeof s[k] === "boolean" ? (s[k] as boolean) : DEFAULT_DIGEST_PREFERENCES.sections[k]])
  ) as Record<DigestSection, boolean>;
  const lastSent = Object.fromEntries(
    Object.entries(obj(raw.lastSent)).filter(([k, v]) => /^[0-9a-f-]{36}$/i.test(k) && typeof v === "string" && !Number.isNaN(Date.parse(v)))
  ) as Record<string, string>;
  return { frequency, sections, lastSent };
}

/** True when a digest is due at `now` (UTC): daily every day, weekly on Mondays; never twice a day. */
export function isDigestDue(prefs: DigestPreferences, workspaceId: string, now = new Date()): boolean {
  if (prefs.frequency === "off") return false;
  if (prefs.frequency === "weekly" && now.getUTCDay() !== 1) return false;
  const last = prefs.lastSent[workspaceId];
  if (!last) return true;
  return now.getTime() - Date.parse(last) >= 20 * 60 * 60 * 1000;
}

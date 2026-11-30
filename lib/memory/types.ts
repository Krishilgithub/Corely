/**
 * Shared memory vocabulary. Client-safe (no server imports): the Memory page imports the helpers too.
 *
 * Memory types (OrgMemory.type, mirrored in .category for extracted rows):
 *   decision   something decided or chosen (newer decisions on the same topic supersede older ones)
 *   fact       a lasting fact (owner, architecture, constraint, customer)
 *   risk       a risk or blocker
 *   commitment someone promised to do something, usually by a date
 *   milestone  a release, launch, deadline or completed phase
 *   question   an open question
 *
 * The topic of a memory ("pricing model", "auth provider") is what makes two decisions comparable.
 * There is no topic column, so it is stored as a badge "topic:<topic>" and hidden from the tag list.
 */

export const MEMORY_TYPES = ["decision", "fact", "risk", "commitment", "milestone", "question"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export const TOPIC_PREFIX = "topic:";

export function isMemoryType(value: unknown): value is MemoryType {
  return typeof value === "string" && (MEMORY_TYPES as readonly string[]).includes(value);
}

/** Lower-case, single-spaced, at most 60 characters, without surrounding punctuation. */
export function normalizeTopic(value: string | null | undefined): string | null {
  const t = (value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s/&+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
  return t.length >= 2 ? t : null;
}

/** Normalised title, for spotting the same item said twice. */
export function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function asStrings(badges: unknown): string[] {
  return Array.isArray(badges) ? badges.filter((b): b is string => typeof b === "string") : [];
}

export function topicOf(badges: unknown): string | null {
  const tag = asStrings(badges).find((b) => b.startsWith(TOPIC_PREFIX));
  return tag ? normalizeTopic(tag.slice(TOPIC_PREFIX.length)) : null;
}

/** Badges people see (the topic badge is shown separately). */
export function visibleBadges(badges: unknown): string[] {
  return asStrings(badges).filter((b) => !b.startsWith(TOPIC_PREFIX));
}

/** Replaces the topic badge (null removes it). */
export function withTopic(badges: unknown, topic: string | null): string[] {
  const rest = visibleBadges(badges);
  const t = normalizeTopic(topic);
  return t ? [...rest, `${TOPIC_PREFIX}${t}`] : rest;
}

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
 * It lives in OrgMemory.topic (normalised with normalizeTopic), which dedupe and supersede use. It used to
 * be stored only as a hidden badge "topic:<topic>"; prisma/sql/101_memory_topic.sql backfilled the column
 * from those badges, and the badge is still written next to the column for readers outside lib/memory
 * that call topicOf(badges). Read with memoryTopic(row): the column, else the badge.
 *
 * When a person corrects an extracted memory, the first edit adds a hidden badge "orig:<key>" (a hash of
 * the type and title Noviant extracted, never the text itself), so re-extraction of the same document can
 * still recognise the item and leave the corrected row alone (lib/memory/edits.ts, extract.ts).
 */

export const MEMORY_TYPES = ["decision", "fact", "risk", "commitment", "milestone", "question"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export const TOPIC_PREFIX = "topic:";
export const ORIGIN_PREFIX = "orig:";
const HIDDEN_PREFIXES = [TOPIC_PREFIX, ORIGIN_PREFIX];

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

/** Badges people see (the topic badge is shown separately; the origin badge never). */
export function visibleBadges(badges: unknown): string[] {
  return asStrings(badges).filter((b) => !HIDDEN_PREFIXES.some((p) => b.startsWith(p)));
}

/** Hidden bookkeeping badges other than the topic (the origin key), to carry over when tags are replaced. */
export function hiddenBadges(badges: unknown): string[] {
  return asStrings(badges).filter((b) => b.startsWith(ORIGIN_PREFIX));
}

/** The origin key of a corrected extracted memory, or null. */
export function originKeyOf(badges: unknown): string | null {
  const tag = asStrings(badges).find((b) => b.startsWith(ORIGIN_PREFIX));
  return tag ? tag.slice(ORIGIN_PREFIX.length) || null : null;
}

/** The topic of a memory row: the topic column, falling back to the legacy badge. */
export function memoryTopic(row: { topic?: string | null; badges?: unknown }): string | null {
  return normalizeTopic(row.topic ?? null) ?? topicOf(row.badges);
}

/** Replaces the topic badge (null removes it). Keeps every other badge, including hidden ones. */
export function withTopic(badges: unknown, topic: string | null): string[] {
  const rest = asStrings(badges).filter((b) => !b.startsWith(TOPIC_PREFIX));
  const t = normalizeTopic(topic);
  return t ? [...rest, `${TOPIC_PREFIX}${t}`] : rest;
}

// ── Extraction opt-out (stored in Source.config) ─────────────────────────────
// Document.metadata is rewritten by every sync, so per-document opt-outs live on the source too.

/** Source.config key: "off" stops automatic memory extraction for the whole source. */
export const EXTRACTION_CONFIG_KEY = "memoryExtraction";
/** Source.config key: document ids of this source Noviant must not learn from. */
export const EXTRACTION_OFF_DOCS_KEY = "memoryExtractionOffDocuments";
/** At most this many per-document opt-outs per source (beyond it, turn the whole source off). */
export const MAX_EXTRACTION_OFF_DOCS = 2000;

function configObject(config: unknown): Record<string, unknown> {
  return config && typeof config === "object" && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
}

/** True when automatic extraction is turned off for this whole source. */
export function isSourceExtractionOff(config: unknown): boolean {
  return configObject(config)[EXTRACTION_CONFIG_KEY] === "off";
}

/** Document ids of this source that Noviant must not learn from. */
export function extractionOffDocuments(config: unknown): string[] {
  return asStrings(configObject(config)[EXTRACTION_OFF_DOCS_KEY]);
}

/** True when Noviant must not extract memory from this document (source or document turned off). */
export function isExtractionOff(config: unknown, documentId: string): boolean {
  return isSourceExtractionOff(config) || extractionOffDocuments(config).includes(documentId);
}

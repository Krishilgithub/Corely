/**
 * A person's correction always wins over automatic re-extraction.
 *
 * Every edit made by a person (the Memory page, or an admin in "Manage memory") stamps
 * `editedById` / `editedAt`. lib/memory/extract.ts then never updates, removes or supersedes that row.
 * For an extracted memory the first edit also records a hidden origin badge (a hash of the type and
 * title Noviant extracted), so when the document is re-read Noviant still recognises the item and does
 * not add the uncorrected version back next to the corrected one. Only the hash is stored, so a
 * correction that removes something sensitive from the text doesn't keep a copy of it.
 */
import { createHash } from "crypto";
import { ORIGIN_PREFIX, normalizeTitle, originKeyOf } from "./types";

/** Stable key for "this item as Noviant extracted it". */
export function originKey(type: string | null | undefined, title: string): string {
  return createHash("sha256").update(`${type ?? ""}|${normalizeTitle(title)}`).digest("hex").slice(0, 20);
}

export interface EditableMemory {
  authorId: string | null;
  sourceDocumentId: string | null;
  type: string | null;
  title: string;
  badges: unknown;
}

/**
 * `badges` with the origin badge added when `current` is an extracted memory that has none yet.
 * Call with the badges about to be saved and the row as it is BEFORE the edit.
 */
export function withOriginBadge(badges: string[], current: EditableMemory): string[] {
  const extracted = current.authorId === null && current.sourceDocumentId !== null;
  if (!extracted || badges.some((b) => b.startsWith(ORIGIN_PREFIX))) return badges;
  const existing = originKeyOf(current.badges);
  return [...badges, `${ORIGIN_PREFIX}${existing ?? originKey(current.type, current.title)}`];
}

/** Fields every human edit sets. */
export function editStamp(userId: string, now = new Date()) {
  return { editedById: userId, editedAt: now, updatedAt: now };
}

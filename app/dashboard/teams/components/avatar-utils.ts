/** Avatar helpers (no JSX, so vitest can test them). */

export const AVATAR_TONES = ["brand", "alt", "success", "warning", "info", "neutral"] as const;
export type AvatarTone = (typeof AVATAR_TONES)[number];

/** Up to two initials from a name or email: "Priya Raman" → "PR", "ops@acme.test" → "OP". */
export function personInitials(label: string): string {
  const clean = label.trim().replace(/@.*$/, "");
  const words = clean.split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** A stable tint for a name: the same person always gets the same colour. */
export function avatarTone(label: string): AvatarTone {
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

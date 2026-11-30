import { avatarTone, personInitials } from "./avatar-utils";
import "../avatar-stack.css";

export type AvatarPerson = { id?: string; name: string | null; email?: string | null };

/** One round initials avatar. The tint comes from the name, so a person keeps the same colour everywhere. */
export function Avatar({ person, size = "md", className }: { person: AvatarPerson; size?: "sm" | "md" | "lg"; className?: string }) {
  const label = person.name || person.email || "Unknown";
  return (
    <span className={`av av--${size} ${className ?? ""}`} data-tone={avatarTone(label)} title={label} aria-hidden="true">
      {personInitials(label)}
    </span>
  );
}

/**
 * Overlapping avatars with a "+N" chip, e.g. the members of a team. The accessible name is a
 * plain sentence; the circles themselves are decoration.
 */
export function AvatarStack({ people, max = 4, size = "md", label }: { people: AvatarPerson[]; max?: number; size?: "sm" | "md"; label?: string }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  const names = people.map((p) => p.name || p.email || "Unknown");
  const sr = label ?? (names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`);
  return (
    <span className={`av-stack av-stack--${size}`} title={names.join(", ")}>
      {shown.map((p, i) => (
        <Avatar key={p.id ?? `${p.name}-${i}`} person={p} size={size} />
      ))}
      {rest > 0 && (
        <span className={`av av--${size} av--more`} aria-hidden="true">
          +{rest}
        </span>
      )}
      <span className="sr-only">{sr}</span>
    </span>
  );
}

import { cn } from "@/lib/utils";

/**
 * A keyboard shortcut hint: one key cap per key. Decorative by default
 * (the control it sits on carries aria-keyshortcuts or the text in its label).
 *   <Kbd keys={["G", "H"]} />   <Kbd keys={["⌘", "K"]} />
 */
export function Kbd({ keys, className, decorative = true }: { keys: string[]; className?: string; decorative?: boolean }) {
  return (
    <span className={cn("ui-kbd-group", className)} aria-hidden={decorative || undefined}>
      {keys.map((k, i) => (
        <kbd key={`${k}-${i}`} className="ui-kbd">{k}</kbd>
      ))}
    </span>
  );
}

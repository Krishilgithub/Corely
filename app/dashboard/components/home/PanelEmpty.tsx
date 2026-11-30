import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * Empty state inside a Home panel: a soft icon well, one short title and one line of guidance.
 * Used by every desktop Home panel so they read the same (styles in home.css).
 */
export default function PanelEmpty({
  icon: Icon,
  title,
  hint,
  tone = "neutral",
  action,
}: {
  icon: LucideIcon;
  title: ReactNode;
  hint?: ReactNode;
  /** "success" for an all-clear ("nothing needs attention"), otherwise neutral. */
  tone?: "neutral" | "success";
  action?: ReactNode;
}) {
  return (
    <div className="hm-empty" data-tone={tone}>
      <span className="hm-empty-icon" aria-hidden="true">
        <Icon strokeWidth={1.75} />
      </span>
      <p className="hm-empty-title">{title}</p>
      {hint && <p className="hm-empty-hint">{hint}</p>}
      {action && <div className="hm-empty-action">{action}</div>}
    </div>
  );
}

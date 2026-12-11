import type { ReactNode } from "react";
import { FlaskConical } from "lucide-react";

/**
 * The quiet inset row every preview screen shows: what is sample data and that nothing is saved.
 * Remove it from a screen once that screen reads and writes real data.
 */
export function PreviewNote({ children }: { children: ReactNode }) {
  return (
    <div className="agx-preview" role="note">
      <FlaskConical size={16} aria-hidden="true" className="agx-preview__icon" />
      <p className="agx-preview__text">
        <strong>Preview.</strong> {children}
      </p>
    </div>
  );
}

/** Toast text for any action that would need the backend. */
export const PREVIEW_NOT_SAVED = "Preview: not saved yet";

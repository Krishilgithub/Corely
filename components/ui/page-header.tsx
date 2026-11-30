import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export type Crumb = { label: ReactNode; href?: string };

export type PageHeaderProps = {
  /** The page name (h1). */
  title: ReactNode;
  /** One line under the title. `subtitle` is the older name for the same slot. */
  description?: ReactNode;
  subtitle?: ReactNode;
  /** Small uppercase label above the title, e.g. "Workspace". Ignored when breadcrumbs are given. */
  eyebrow?: ReactNode;
  /** Trail above the title; the last crumb is the current page (no href needed). */
  breadcrumbs?: Crumb[];
  /** Optional icon or icon well left of the title. */
  icon?: ReactNode;
  /** Buttons on the right: secondary ones first, the one primary action last. */
  actions?: ReactNode;
  /** Full-width row under the header, e.g. AnimatedTabs or a filter bar. */
  children?: ReactNode;
  className?: string;
};

/**
 * PageHeader: the top of every dashboard page.
 *   breadcrumbs / eyebrow → title (26px/600) → one-line description; actions on the right.
 *
 *   <PageHeader
 *     eyebrow="Knowledge"
 *     title="Sources"
 *     description="Connect your tools and keep their content in sync."
 *     actions={<><button className="ui-btn ui-btn--secondary">Upload</button><button className="ui-btn ui-btn--primary">Add source</button></>}
 *   />
 */
export function PageHeader({ title, description, subtitle, eyebrow, breadcrumbs, icon, actions, children, className }: PageHeaderProps) {
  const desc = description ?? subtitle;
  return (
    <div className={cn("ui-page-header", className)}>
      <div className="ui-page-header__text">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="ui-breadcrumbs">
            <ol>
              {breadcrumbs.map((c, i) => {
                const last = i === breadcrumbs.length - 1;
                return (
                  <li key={i}>
                    {c.href && !last ? (
                      <Link href={c.href} className="ui-breadcrumbs__link">{c.label}</Link>
                    ) : (
                      <span aria-current={last ? "page" : undefined}>{c.label}</span>
                    )}
                    {!last && <ChevronRight aria-hidden="true" className="ui-breadcrumbs__sep" />}
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : eyebrow ? (
          <p className="type-eyebrow ui-page-header__eyebrow">{eyebrow}</p>
        ) : null}
        <div className="ui-page-header__title-row">
          {icon && <span className="ui-page-header__icon">{icon}</span>}
          <h1 className="type-title">{title}</h1>
        </div>
        {desc && <p className="type-subtitle ui-page-header__desc">{desc}</p>}
      </div>
      {actions && <div className="ui-page-header__actions">{actions}</div>}
      {children && <div className="ui-page-header__below">{children}</div>}
    </div>
  );
}

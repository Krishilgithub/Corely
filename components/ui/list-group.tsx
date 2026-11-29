import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Grouped option list, like the iPhone Settings app ("inset grouped" list): a small grey heading
 * above a rounded card, one row per option, dividers that start after the icon. Use it for menus,
 * settings and short lists of links on phones. Inspired by the Vyapar app.
 */
export function ListGroup({
  title,
  footer,
  children,
  className,
}: {
  title?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("ui-list-group", className)}>
      {title && <h2 className="ui-list-group__title">{title}</h2>}
      <div className="ui-list-group__card">{children}</div>
      {footer && <p className="ui-list-group__footer">{footer}</p>}
    </section>
  );
}

const TONES = {
  accent: "ui-list-tile--accent",
  blue: "ui-list-tile--blue",
  green: "ui-list-tile--green",
  violet: "ui-list-tile--violet",
  amber: "ui-list-tile--amber",
  slate: "ui-list-tile--slate",
  red: "ui-list-tile--red",
  teal: "ui-list-tile--teal",
} as const;
export type ListTone = keyof typeof TONES;

/** Small rounded icon tile at the start of a row: a coloured square with a white symbol. */
export function ListIcon({ icon: Icon, tone = "slate" }: { icon: LucideIcon; tone?: ListTone }) {
  return (
    <span className={cn("ui-list-tile", TONES[tone])} aria-hidden="true">
      <Icon size={17} strokeWidth={2.1} />
    </span>
  );
}

/**
 * One row in a ListGroup. Give it `href` to open a page or `onClick` to run an action.
 * `value` shows the current setting or a count in grey on the right. Rows are at least 44px tall.
 */
export function ListRow({
  icon,
  tone,
  label,
  hint,
  value,
  href,
  onClick,
  destructive,
  chevron = true,
  badge,
  className,
}: {
  icon?: LucideIcon;
  tone?: ListTone;
  label: ReactNode;
  hint?: ReactNode;
  value?: ReactNode;
  href?: string;
  onClick?: () => void;
  destructive?: boolean;
  chevron?: boolean;
  /** A count or dot shown before the value, e.g. unread notifications. */
  badge?: ReactNode;
  className?: string;
}) {
  const body = (
    <>
      {icon && <ListIcon icon={icon} tone={tone} />}
      <span className="ui-list-row__main">
        <span className="ui-list-row__text">
          <span className={cn("ui-list-row__label", destructive && "ui-list-row__label--danger")}>{label}</span>
          {hint && <span className="ui-list-row__hint">{hint}</span>}
        </span>
        {badge !== undefined && badge !== null && badge !== false && <span className="ui-list-row__badge">{badge}</span>}
        {value !== undefined && <span className="ui-list-row__value">{value}</span>}
        {chevron && (href || onClick) && <ChevronRight className="ui-list-row__chevron" size={18} aria-hidden="true" />}
      </span>
    </>
  );
  const cls = cn("ui-list-row", (href || onClick) && "ui-list-row--action press", className);
  if (href) {
    return (
      <Link href={href} className={cls}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}

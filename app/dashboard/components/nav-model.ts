import {
  Home,
  MessageSquare,
  FolderKanban,
  Brain,
  Lightbulb,
  Link2,
  Users,
  Workflow,
  ShieldCheck,
  Settings,
  Activity,
  Bot,
  LayoutGrid,
  type LucideIcon,
} from "lucide-react";

/** One page in the desktop sidebar. */
/** `tag` is a small quiet label after the name, e.g. "Preview" for screens that still show sample data. */
export type NavLink = { label: string; href: string; icon: LucideIcon; badge?: "approvals"; tag?: string };
/** A labelled group of pages. A section without a label sits at the top. */
export type NavSection = { label?: string; items: NavLink[] };

export const NAV_SECTIONS: NavSection[] = [
  {
    items: [
      { label: "Home", href: "/dashboard", icon: Home },
      { label: "Ask Corely", href: "/dashboard/ask-corely", icon: MessageSquare },
      { label: "Projects", href: "/dashboard/projects", icon: FolderKanban },
    ],
  },
  {
    label: "Knowledge",
    items: [
      { label: "Memory", href: "/dashboard/memory", icon: Brain },
      { label: "Insights", href: "/dashboard/insights", icon: Lightbulb },
      { label: "Sources", href: "/dashboard/sources", icon: Link2 },
    ],
  },
  {
    label: "Workspace",
    items: [
      { label: "Pipeline", href: "/dashboard/pipeline", icon: Activity },
      { label: "Teams", href: "/dashboard/teams", icon: Users },
      { label: "Agents", href: "/dashboard/agents", icon: Bot, tag: "Preview" },
      { label: "Automations", href: "/dashboard/workflows", icon: Workflow },
      { label: "Catalogue", href: "/dashboard/catalogue", icon: LayoutGrid, tag: "Preview" },
      { label: "Approvals", href: "/dashboard/approvals", icon: ShieldCheck, badge: "approvals" },
    ],
  },
];

/** Pinned under the sections, above the plan card. */
export const NAV_FOOTER: NavLink[] = [{ label: "Settings", href: "/dashboard/settings", icon: Settings }];

/** Home matches only itself; every other link also matches its sub-pages. */
export function isActivePath(pathname: string, href: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The one nav link that should show as current for this address (longest match wins). */
export function activeHref(pathname: string): string | null {
  const all = [...NAV_SECTIONS.flatMap(s => s.items), ...NAV_FOOTER];
  const hits = all.filter(l => isActivePath(pathname, l.href)).sort((a, b) => b.href.length - a.href.length);
  return hits[0]?.href ?? null;
}

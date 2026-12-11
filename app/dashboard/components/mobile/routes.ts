/**
 * Route facts for the phone shell: the name shown in the top bar, which pages are tab roots,
 * and where Back goes when there is no in-app history to return to.
 */

import { SETTINGS_TABS } from "../../settings/components/tabs";

export const TAB_ROOTS = ["/dashboard", "/dashboard/ask-corely", "/dashboard/sources", "/dashboard/menu"] as const;

const TITLES: Record<string, string> = {
  "/dashboard": "Home",
  "/dashboard/ask-corely": "Ask Corely",
  "/dashboard/sources": "Sources",
  "/dashboard/menu": "Menu",
  "/dashboard/projects": "Projects",
  "/dashboard/memory": "Memory",
  "/dashboard/insights": "Insights",
  "/dashboard/teams": "Teams",
  "/dashboard/workflows": "Automations",
  "/dashboard/agents": "Agents",
  "/dashboard/agents/new": "New agent",
  "/dashboard/catalogue": "Catalogue",
  "/dashboard/approvals": "Approvals",
  "/dashboard/pipeline": "Pipeline",
  "/dashboard/notifications": "Notifications",
  "/dashboard/profile": "Profile",
  "/dashboard/settings": "Settings",
};

function clean(pathname: string) {
  return pathname.replace(/\/+$/, "") || "/";
}

/** The short page name shown in the phone top bar once the page is scrolled. */
export function pageTitle(pathname: string): string {
  const p = clean(pathname);
  if (TITLES[p]) return TITLES[p];
  if (p.startsWith("/dashboard/projects/")) return "Project";
  if (p.startsWith("/dashboard/teams/")) return "Team";
  if (p.startsWith("/dashboard/settings/")) {
    const slug = p.split("/")[3];
    return SETTINGS_TABS.find(t => t.slug === slug)?.label ?? "Settings";
  }
  return "Corely";
}

/** The four tab pages show the logo; every other dashboard page shows a back chevron. */
export function isTabRoot(pathname: string) {
  return (TAB_ROOTS as readonly string[]).includes(clean(pathname));
}

/** Where Back goes when the page was opened directly (no earlier page in this visit). */
export function parentPath(pathname: string): string {
  const p = clean(pathname);
  if (p.startsWith("/dashboard/projects/")) return "/dashboard/projects";
  if (p.startsWith("/dashboard/teams/")) return "/dashboard/teams";
  if (p.startsWith("/dashboard/settings/")) return "/dashboard/settings";
  return "/dashboard/menu";
}

/** Which tab is lit: 0 Home, 1 Ask, 2 Sources, 3 Menu (everything else). */
export function activeTabIndex(pathname: string): number {
  const p = clean(pathname);
  if (p === "/dashboard") return 0;
  if (p === "/dashboard/ask-corely" || p.startsWith("/dashboard/ask-corely/")) return 1;
  if (p === "/dashboard/sources" || p.startsWith("/dashboard/sources/")) return 2;
  return 3;
}

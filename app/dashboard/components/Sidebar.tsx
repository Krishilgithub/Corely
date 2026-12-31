"use client";

import { useAuth } from "../../lib/auth-context";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { apiFetch } from "@/lib/client-api";
import { useIsCompact } from "@/lib/mobile";
import { LogOut, FileText, MessagesSquare } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { usePendingApprovals } from "../approvals/use-pending-approvals";
import { DesktopWorkspaceSwitcher } from "./WorkspaceSwitcher";
import { NAV_SECTIONS, NAV_FOOTER, activeHref, isActivePath, type NavLink } from "./nav-model";
import { Kbd } from "@/components/ui/kbd";
import { goKeys, useModKey, withShortcut } from "@/lib/shortcuts";

/** Up/Down/Home/End move focus between the visible links and buttons in the nav. */
function handleNavKeys(e: ReactKeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("a[href], button")).filter(
    el => el.offsetParent !== null
  );
  if (items.length === 0) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i === -1) return;
  e.preventDefault();
  const next =
    e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next].focus();
}

type Usage = { plan: string; docsIndexed: number; chatsThisMonth: number };

/**
 * Desktop sidebar (≥1025px). Phones and small tablets use the phone shell's tab bar and
 * Menu page instead (components/mobile, app/dashboard/menu), so this unmounts there.
 *
 * Layout: logo + collapse, workspace switcher, grouped sections (small uppercase labels),
 * Settings, then the plan card and the signed-in user. The current page gets a soft orange
 * tint and a 3px indicator on the left that glides between items (framer-motion layoutId).
 * Collapsed (html[data-sidebar="collapsed"], 72px) it becomes an icon rail.
 */

/**
 * Sidebar toggle glyph: a window outline whose left pane is drawn in and a chevron that points
 * the way the sidebar will move. Replaces the stock panel icon, which read as a generic menu.
 */
function SidebarToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="db-collapse-icon">
      <rect x="2.75" y="3.75" width="14.5" height="12.5" rx="3" stroke="currentColor" strokeWidth="1.5" />
      <rect className="db-collapse-icon__pane" x="4.25" y="5.25" width="3.5" height="9.5" rx="1.25" fill="currentColor" />
      <path
        d={collapsed ? "M11.25 7.75 13.5 10l-2.25 2.25" : "M13.5 7.75 11.25 10l2.25 2.25"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function Sidebar() {
  const compact = useIsCompact();
  return compact ? null : <DesktopSidebar />;
}

function DesktopSidebar() {
  const pathname = usePathname() ?? "";
  const { user, workspace, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const pendingApprovals = usePendingApprovals();
  const reduce = useReducedMotion();
  // Null until loaded; the plan card stays hidden rather than showing made-up zeros.
  const [usage, setUsage] = useState<Usage | null>(null);
  const current = activeHref(pathname);

  useEffect(() => {
    apiFetch<Usage>("/api/usage")
      .then(data => {
        if (data && typeof data.docsIndexed === "number") setUsage(data);
      })
      .catch(() => setUsage(null));
  }, []);

  // The boot script in app/layout.tsx sets data-sidebar before paint; read it back.
  useEffect(() => {
    setCollapsed(document.documentElement.getAttribute("data-sidebar") === "collapsed");
  }, []);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    if (next) document.documentElement.setAttribute("data-sidebar", "collapsed");
    else document.documentElement.removeAttribute("data-sidebar");
    try { localStorage.setItem("corely-sidebar", next ? "collapsed" : "expanded"); } catch {}
  };

  // Ctrl/⌘ + \ toggles the sidebar (the shortcut Notion and Linear users already know).
  const modKey = useModKey();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "\\" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        document.getElementById("db-collapse-btn")?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const knownPlan = usage?.plan || workspace?.plan || null;
  const planLabel = (knownPlan || "Free").replace(/^\w/, c => c.toUpperCase());
  // Workspace card subtitle: only what is known (nothing made up while loading).
  const wsSubtitle = [knownPlan ? `${planLabel} plan` : null, user?.roleName || null].filter(Boolean).join(" · ") || undefined;
  const initial = user?.name ? user.name.charAt(0).toUpperCase() : "U";
  // Usage counts reset on the 1st (UTC), so the month is named in UTC as well.
  const monthName = new Date().toLocaleDateString([], { month: "long", timeZone: "UTC" });

  const renderLink = (item: NavLink) => {
    const active = item.href === current;
    const Icon = item.icon;
    const count = item.badge === "approvals" ? pendingApprovals : 0;
    const keys = goKeys(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        className={`db-nav-item${active ? " active" : ""}`}
        aria-current={active ? "page" : undefined}
        title={withShortcut(item.label, keys)}
      >
        {active && (
          <motion.span
            layoutId="db-nav-active"
            className="db-nav-active"
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 42, mass: 0.7 }}
            aria-hidden="true"
          />
        )}
        <Icon strokeWidth={1.9} aria-hidden="true" />
        <span className="db-nav-item-label">{item.label}</span>
        {item.tag && <span className="db-nav-tag">{item.tag}</span>}
        {count > 0 && (
          <span className="db-nav-count" aria-label={`${count} waiting`}>
            {count > 99 ? "99+" : count}
          </span>
        )}
        {/* Shown on hover: press G, then the key. */}
        {keys && count === 0 && !item.tag && <Kbd keys={keys} className="db-nav-kbd" />}
      </Link>
    );
  };

  return (
    <aside id="db-sidebar" className="db-sidebar" aria-label="Sidebar">
      <div className="db-sidebar-inner">
        {/* Header: logo, wordmark, collapse */}
        <div className="db-sidebar-header">
          <Link href="/" className="db-logo-link" aria-label="Noviant">
            <span className="db-logo-tile">
              <CorelyLogo size={18} />
            </span>
            <span className="db-logo-text">Noviant</span>
          </Link>
          <button
            id="db-collapse-btn"
            type="button"
            className="db-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-keyshortcuts="Control+Backslash Meta+Backslash"
            aria-expanded={!collapsed}
            aria-controls="db-sidebar"
            title={`${collapsed ? "Expand" : "Collapse"} sidebar (${modKey} \\)`}
          >
            <SidebarToggleIcon collapsed={collapsed} />
          </button>
        </div>

        {/* Workspace switcher (ENT-31): switch, create or leave a workspace. */}
        <div className="db-sidebar-ws">
          <DesktopWorkspaceSwitcher
            variant="sidebar"
            currentName={workspace?.name || "Workspace"}
            subtitle={wsSubtitle}
          />
        </div>

        {/* Navigation */}
        <nav className="db-nav" aria-label="Dashboard navigation" onKeyDown={handleNavKeys}>
          {NAV_SECTIONS.map((section, i) => (
            <div key={section.label ?? `section-${i}`} className="db-nav-section" role="group" aria-label={section.label ?? "Main"}>
              {section.label && (
                <span className="db-nav-section-label" aria-hidden="true">
                  {section.label}
                </span>
              )}
              {section.items.map(renderLink)}
            </div>
          ))}
          <div className="db-nav-spacer" />
          <div className="db-nav-section db-nav-section--footer">{NAV_FOOTER.map(renderLink)}</div>
        </nav>

        {/* Footer: plan, account, log out */}
        <div className="db-sidebar-footer">
          {usage && (
            <div className="db-plan-card" aria-label="Workspace usage">
              {/* Plain counts only: no plan limits are shown here. The plan itself is on the workspace card above. */}
              <div className="db-plan-row">
                <span><FileText aria-hidden="true" /> Documents indexed</span>
                <strong>{usage.docsIndexed.toLocaleString()}</strong>
              </div>
              <div className="db-plan-row">
                {/* Name the month: on the 1st a bare "this month: 0" reads like a bug next to older chats. */}
                <span><MessagesSquare aria-hidden="true" /> Chats in {monthName}</span>
                <strong>{usage.chatsThisMonth.toLocaleString()}</strong>
              </div>
            </div>
          )}

          {/* The account menu lives in the Topbar; this row opens the profile. */}
          <div className="db-user-wrap">
            <Link
              href="/dashboard/profile"
              className="db-user-row"
              aria-current={isActivePath(pathname, "/dashboard/profile") ? "page" : undefined}
              aria-label={`Your profile: ${user?.name || "User"}, ${user?.roleName || "Member"}`}
              title="Your profile"
            >
              <span className="db-user-info">
                <span className="db-user-avatar" aria-hidden="true">{initial}</span>
                <span className="db-user-text db-user-text--stack">
                  <span className="db-user-name">{user?.name || "User"}</span>
                  <span className="db-user-role">{user?.email || user?.roleName || "Member"}</span>
                </span>
              </span>
            </Link>
            <button type="button" className="db-logout-btn" onClick={() => logout()} title="Log out" aria-label="Log out">
              <LogOut strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

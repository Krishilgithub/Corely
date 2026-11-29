"use client";

import { useAuth } from "../../lib/auth-context";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { apiFetch } from "@/lib/client-api";
import {
  Home,
  MessageSquare,
  FolderKanban,
  Library,
  Link2,
  Building2,
  Settings,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  X,
  LogOut,
} from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";

// ── Navigation model ────────────────────────────────────────────────────────
type NavChild = { label: string; href: string };
type NavItem =
  | { kind: "link"; label: string; icon: ComponentType<{ strokeWidth?: number }>; href: string }
  | { kind: "group"; label: string; icon: ComponentType<{ strokeWidth?: number }>; children: NavChild[] }
  | { kind: "divider" };

const NAV: NavItem[] = [
  { kind: "link", label: "Home", icon: Home, href: "/dashboard" },
  { kind: "link", label: "Ask Corely", icon: MessageSquare, href: "/dashboard/ask-corely" },
  { kind: "link", label: "Projects", icon: FolderKanban, href: "/dashboard/projects" },
  {
    kind: "group",
    label: "Knowledge",
    icon: Library,
    children: [
      { label: "Memory", href: "/dashboard/memory" },
      { label: "Insights", href: "/dashboard/insights" },
    ],
  },
  { kind: "link", label: "Sources", icon: Link2, href: "/dashboard/sources" },
  {
    kind: "group",
    label: "Workspace",
    icon: Building2,
    children: [
      { label: "Teams", href: "/dashboard/teams" },
      { label: "Automations", href: "/dashboard/workflows" },
    ],
  },
  { kind: "divider" },
  { kind: "link", label: "Settings", icon: Settings, href: "/dashboard/settings" },
];

// Home matches only itself; every other link also matches its sub-pages.
function isActivePath(pathname: string, href: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Up/Down/Home/End move focus between the visible links and toggles in the nav. */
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

function closeMobileSidebar() {
  if (typeof document !== "undefined") {
    document.body.classList.remove("mobile-sidebar-open");
  }
}

// ── Branch connector: the tree line next to a group's children ───────────────
// Each child row is 32px tall. The active branch is drawn on top in orange.
function BranchConnector({ count, activeIndex }: { count: number; activeIndex: number }) {
  if (count <= 0) return null;
  const height = 32 * count - 8;
  const path =
    `M0.75 0V12 M24.75 24H8.75C4.33 24 0.75 20.42 0.75 16V12` +
    Array.from({ length: count - 1 }, (_, i) => {
      const y = 56 + i * 32;
      return ` M0.75 12V${y - 8}C0.75 ${y - 3.92} 4.33 ${y} 8.75 ${y}H24.75`;
    }).join("");
  const activeY = 24 + activeIndex * 32;
  const activePath =
    activeIndex >= 0 ? `M0.75 0V${activeY - 8}C0.75 ${activeY - 3.92} 4.33 ${activeY} 8.75 ${activeY}H24.75` : null;

  return (
    <svg
      className="db-branch"
      width="26"
      height={height + 20}
      viewBox={`0 -20 26 ${height + 20}`}
      fill="none"
      aria-hidden="true"
    >
      <path d={path} className="db-branch-track" strokeWidth="1.5" />
      {activePath && <path d={activePath} className="db-branch-active" strokeWidth="1.5" />}
    </svg>
  );
}

export default function Sidebar() {
  const pathname = usePathname() ?? "";
  const { user, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  // Null until loaded; the plan card stays hidden rather than showing made-up zeros.
  const [usage, setUsage] = useState<Usage | null>(null);

  // Groups start open.
  const [open, setOpen] = useState<Record<string, boolean>>({
    Knowledge: true,
    Workspace: true,
  });

  // Opening a page inside a closed group opens that group.
  useEffect(() => {
    for (const item of NAV) {
      if (item.kind === "group" && item.children.some(c => isActivePath(pathname, c.href))) {
        setOpen(prev => (prev[item.label] ? prev : { ...prev, [item.label]: true }));
      }
    }
  }, [pathname]);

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

  const planLabel = (usage?.plan || "Free").replace(/^\w/, c => c.toUpperCase());
  const initial = user?.name ? user.name.charAt(0).toUpperCase() : "U";

  return (
    <>
      <aside id="db-sidebar" className="db-sidebar" aria-label="Sidebar">
        <div className="db-sidebar-inner">
          {/* Header: logo, wordmark, collapse */}
          <div className="db-sidebar-header">
            <Link href="/" className="db-logo-link" aria-label="Corely">
              <span className="db-logo-tile">
                <CorelyLogo size={18} />
              </span>
              <span className="db-logo-text">Corely</span>
            </Link>
            <button
              type="button"
              className="db-collapse-btn"
              onClick={toggleCollapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              <PanelLeftClose size={18} />
            </button>
            <button
              type="button"
              className="ui-icon-btn ui-icon-btn--sm db-drawer-close"
              onClick={closeMobileSidebar}
              aria-label="Close menu"
            >
              <X size={16} />
            </button>
          </div>

          {/* Navigation */}
          <nav className="db-nav" aria-label="Dashboard navigation" onKeyDown={handleNavKeys}>
            {NAV.map((item, idx) => {
              if (item.kind === "divider") {
                return <hr key={`divider-${idx}`} className="db-nav-divider" />;
              }

              const Icon = item.icon;

              if (item.kind === "link") {
                const active = isActivePath(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`db-nav-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={item.label}
                    onClick={closeMobileSidebar}
                  >
                    <Icon strokeWidth={2} aria-hidden="true" />
                    <span className="db-nav-item-label">{item.label}</span>
                  </Link>
                );
              }

              // Group with children
              const activeIndex = item.children.findIndex(c => isActivePath(pathname, c.href));
              const groupActive = activeIndex >= 0;
              const isOpen = !!open[item.label];
              const panelId = `nav-group-${item.label.toLowerCase()}`;

              return (
                <div key={item.label} className="db-nav-group">
                  {/* In the collapsed rail the group icon jumps to its first page. */}
                  <Link
                    href={item.children[0].href}
                    className={`db-nav-item db-nav-group-rail${groupActive ? " active" : ""}`}
                    title={`${item.label}: ${item.children[0].label}`}
                    aria-label={`${item.label}: ${item.children[0].label}`}
                    aria-current={activeIndex === 0 ? "page" : undefined}
                    onClick={closeMobileSidebar}
                  >
                    <Icon strokeWidth={2} aria-hidden="true" />
                  </Link>
                  <button
                    type="button"
                    className={`db-nav-item db-nav-group-toggle${groupActive ? " active" : ""}`}
                    onClick={() => setOpen(prev => ({ ...prev, [item.label]: !prev[item.label] }))}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                  >
                    <Icon strokeWidth={2} aria-hidden="true" />
                    <span className="db-nav-item-label">{item.label}</span>
                    <ChevronDown className="db-nav-chevron" data-open={isOpen ? "true" : "false"} aria-hidden="true" />
                  </button>

                  {isOpen && (
                    <div id={panelId} className="db-subnav">
                      <BranchConnector count={item.children.length} activeIndex={activeIndex} />
                      {item.children.map((child, i) => {
                        const childActive = i === activeIndex;
                        return (
                          <Link
                            key={child.href}
                            href={child.href}
                            className={`db-subnav-link${childActive ? " active" : ""}`}
                            aria-current={childActive ? "page" : undefined}
                            onClick={closeMobileSidebar}
                          >
                            <span>{child.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          {/* Footer: plan, log out, account */}
          <div className="db-sidebar-footer">
            {usage && (
              <div className="db-plan-card">
                {/* Plain counts only: no plan limits are enforced yet */}
                <div className="db-plan-head">
                  <span className="db-plan-tag">{planLabel} plan</span>
                </div>
                <div className="db-plan-row">
                  <span>Documents</span>
                  <span><strong>{usage.docsIndexed.toLocaleString()}</strong></span>
                </div>
                <div className="db-plan-row">
                  <span>Chats this month</span>
                  <span><strong>{usage.chatsThisMonth.toLocaleString()}</strong></span>
                </div>
              </div>
            )}

            <button type="button" className="db-logout-row" onClick={() => { closeMobileSidebar(); logout(); }} title="Log out">
              <LogOut strokeWidth={2} aria-hidden="true" />
              <span className="db-nav-item-label">Log out</span>
            </button>

            {/* The account menu lives in the Topbar; this row opens the profile. */}
            <div className="db-user-wrap">
              <Link
                href="/dashboard/profile"
                className="db-user-row"
                aria-current={isActivePath(pathname, "/dashboard/profile") ? "page" : undefined}
                aria-label={`Your profile: ${user?.name || "User"}, ${user?.roleName || "Member"}`}
                title="Your profile"
                onClick={closeMobileSidebar}
              >
                <span className="db-user-info">
                  <span className="db-user-avatar" aria-hidden="true">{initial}</span>
                  <span className="db-user-text db-user-text--stack">
                    <span className="db-user-name">{user?.name || "User"}</span>
                    <span className="db-user-role">{user?.roleName || "Member"}</span>
                  </span>
                </span>
                <ChevronRight className="db-user-chevron" size={16} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </aside>
      <div
        className="db-mobile-overlay"
        onClick={closeMobileSidebar}
        aria-hidden="true"
      />
    </>
  );
}

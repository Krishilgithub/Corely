"use client";

import { useState, useEffect, useRef, useCallback, useId, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Building2, Bell, ChevronDown, Search, Menu, Sun, Moon, Loader2, Settings, HelpCircle, LogOut, User } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "../../lib/auth-context";
import { useTheme } from "@/components/ThemeProvider";
import { apiFetch } from "@/lib/client-api";
import { switchThemeWithTransition } from "@/lib/theme-transition";
import HelpModal from "./HelpModal";
import { openCommandPalette } from "./CommandPalette";
import {
  type AppNotification,
  type NotificationPage,
  NOTIFICATIONS_CHANGED,
  NotificationIcon,
  announceNotificationsChanged,
  internalLink,
} from "../notifications/notification-utils";

const NOTIF_POLL_MS = 30_000;
const SYNC_POLL_MS = 10_000;
const POPOVER_LIMIT = 8;

/**
 * Runs `fn` now and then every `ms` while the tab is visible. Polling pauses when the
 * tab is hidden and catches up immediately when it becomes visible again.
 */
function useVisiblePolling(fn: () => void, ms: number, enabled = true) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(() => fnRef.current(), ms);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        fnRef.current();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms, enabled]);
}

/** Arrow-key / Home / End movement between menu items, for role="menu" popovers. */
function handleMenuKeys(e: ReactKeyboardEvent<HTMLElement>) {
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  if (items.length === 0) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  let next = -1;
  if (e.key === "ArrowDown") next = (i + 1) % items.length;
  else if (e.key === "ArrowUp") next = (i - 1 + items.length) % items.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = items.length - 1;
  if (next >= 0) {
    e.preventDefault();
    items[next].focus();
  }
}

export default function Topbar() {
  const { user, workspace, logout } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const router = useRouter();
  const pathname = usePathname();

  const [showNotifs, setShowNotifs] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifState, setNotifState] = useState<"loading" | "ready" | "error">("loading");
  const [isSyncing, setIsSyncing] = useState(false);
  const [shortcut, setShortcut] = useState("Ctrl K");

  const notifRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const userBtnRef = useRef<HTMLButtonElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const notifPanelId = useId();
  const notifTitleId = useId();
  const userMenuId = useId();

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) setShortcut("⌘K");
  }, []);

  // ── Notifications: one poller, paused while the tab is hidden ────────────
  const fetchNotifications = useCallback(async () => {
    try {
      const data = await apiFetch<NotificationPage>(`/api/notifications?limit=${POPOVER_LIMIT}`);
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
      setNotifState("ready");
    } catch {
      // Keep the last good list; the popover shows a retry when there is nothing to show.
      setNotifState(prev => (prev === "ready" ? "ready" : "error"));
    }
  }, []);

  useEffect(() => { fetchNotifications(); }, [fetchNotifications]);
  useVisiblePolling(fetchNotifications, NOTIF_POLL_MS);

  useEffect(() => {
    window.addEventListener(NOTIFICATIONS_CHANGED, fetchNotifications);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, fetchNotifications);
  }, [fetchNotifications]);

  // ── Sync pill: check on navigation, poll only while something is syncing ──
  const checkSyncStatus = useCallback(async () => {
    try {
      const data = await apiFetch<{ sources?: { status: string }[] }>("/api/sources");
      setIsSyncing(!!data?.sources?.some(s => s.status === "syncing" || s.status === "pending"));
    } catch {
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => { checkSyncStatus(); }, [checkSyncStatus, pathname]);
  useVisiblePolling(checkSyncStatus, SYNC_POLL_MS, isSyncing);

  // ── Mobile drawer state mirrors the body class the Sidebar uses ──────────
  useEffect(() => {
    const sync = () => setDrawerOpen(document.body.classList.contains("mobile-sidebar-open"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // Close popovers and the drawer when the route changes.
  useEffect(() => {
    setShowNotifs(false);
    setShowUserMenu(false);
    document.body.classList.remove("mobile-sidebar-open");
  }, [pathname]);

  // ── Escape closes whatever is open and returns focus to its trigger ──────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showNotifs) {
        setShowNotifs(false);
        bellRef.current?.focus();
      } else if (showUserMenu) {
        setShowUserMenu(false);
        userBtnRef.current?.focus();
      } else if (document.body.classList.contains("mobile-sidebar-open")) {
        document.body.classList.remove("mobile-sidebar-open");
        document.querySelector<HTMLElement>(".db-hamburger-btn")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showNotifs, showUserMenu]);

  // Close popovers on an outside click.
  useEffect(() => {
    if (!showNotifs && !showUserMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (showNotifs && notifRef.current && !notifRef.current.contains(t)) setShowNotifs(false);
      if (showUserMenu && userRef.current && !userRef.current.contains(t)) setShowUserMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showNotifs, showUserMenu]);

  // Move focus into the account menu when it opens.
  useEffect(() => {
    if (!showUserMenu) return;
    const id = requestAnimationFrame(() => {
      userMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [showUserMenu]);

  const markAllAsRead = async () => {
    try {
      await apiFetch("/api/notifications", { method: "PATCH" });
      setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
      setUnreadCount(0);
      announceNotificationsChanged();
    } catch {
      // The poller will show the true state; nothing else to do here.
    }
  };

  const openNotification = async (n: AppNotification) => {
    const href = internalLink(n.link);
    if (!n.isRead) {
      setNotifications(prev => prev.map(x => (x.id === n.id ? { ...x, isRead: true } : x)));
      setUnreadCount(c => Math.max(0, c - 1));
      try {
        await apiFetch(`/api/notifications/${n.id}/read`, { method: "PATCH" });
        announceNotificationsChanged();
      } catch {
        fetchNotifications();
      }
    }
    if (href) {
      setShowNotifs(false);
      router.push(href);
    }
  };

  const toggleDrawer = () => {
    const open = document.body.classList.toggle("mobile-sidebar-open");
    if (open) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".db-drawer-close")?.focus());
    }
  };

  const initial = user?.name ? user.name.charAt(0).toUpperCase() : user?.email?.charAt(0).toUpperCase() || "U";

  return (
    <header className="db-topbar">
      <div className="db-topbar-left">
        <button
          type="button"
          className="db-hamburger-btn"
          aria-label={drawerOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={drawerOpen}
          aria-controls="db-sidebar"
          onClick={toggleDrawer}
        >
          <Menu size={18} aria-hidden="true" />
        </button>

        {/* Workspace name. Each user has one workspace, so this is a label, not a switcher. */}
        <div className="db-ws-btn db-ws-label" title={workspace?.name || "Workspace"}>
          <Building2 size={16} aria-hidden="true" />
          <span>{workspace?.name || "Workspace"}</span>
        </div>

        {/* Opens the one command palette (also Cmd/Ctrl+K). */}
        <button
          type="button"
          className="db-search-bar"
          onClick={openCommandPalette}
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+K Control+K"
        >
          <span className="db-search-inner">
            <Search size={16} aria-hidden="true" />
            <span className="db-search-text">Search or ask Corely…</span>
          </span>
          <kbd className="db-search-kbd" aria-hidden="true">{shortcut}</kbd>
        </button>
      </div>

      <div className="db-topbar-right">
        {isSyncing && (
          <Link href="/dashboard/sources" className="db-sync-pill" title="A source is syncing. Open Sources for details.">
            <Loader2 className="animate-spin" aria-hidden="true" /> <span>Syncing</span>
          </Link>
        )}

        {/* Search on small screens, where the search field is hidden */}
        <button type="button" className="ui-icon-btn db-search-icon-btn" onClick={openCommandPalette} aria-label="Search or ask Corely">
          <Search size={18} aria-hidden="true" />
        </button>

        <button type="button" className="ui-icon-btn db-help-btn" onClick={() => setShowHelp(true)} aria-label="Help and shortcuts">
          <HelpCircle size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="ui-icon-btn"
          onClick={e => {
            const next = isDark ? "light" : "dark";
            switchThemeWithTransition(next, () => setTheme(next), { x: e.clientX, y: e.clientY });
          }}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          title={isDark ? "Switch to light mode" : "Switch to dark mode"}
        >
          {isDark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
        </button>

        {/* Notifications */}
        <div className="db-popover-anchor" ref={notifRef}>
          <button
            ref={bellRef}
            type="button"
            className="ui-icon-btn db-notif-btn"
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
            aria-expanded={showNotifs}
            aria-controls={showNotifs ? notifPanelId : undefined}
            aria-haspopup="dialog"
            onClick={() => {
              setShowUserMenu(false);
              setShowNotifs(v => !v);
              if (!showNotifs) fetchNotifications();
            }}
          >
            <Bell size={18} aria-hidden="true" />
            {unreadCount > 0 && <span className="db-notif-dot" aria-hidden="true" />}
          </button>

          <AnimatePresence>
            {showNotifs && (
              <motion.div
                id={notifPanelId}
                role="dialog"
                aria-labelledby={notifTitleId}
                className="db-popover ui-popover db-notif-popover"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
              >
                <div className="db-popover-head">
                  <h2 id={notifTitleId} className="type-heading">Notifications</h2>
                  {unreadCount > 0 && (
                    <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={markAllAsRead}>
                      Mark all as read
                    </button>
                  )}
                </div>

                <div className="db-notif-scroll">
                  {notifState === "loading" && notifications.length === 0 ? (
                    <div className="db-notif-empty type-caption" role="status">Loading notifications…</div>
                  ) : notifState === "error" && notifications.length === 0 ? (
                    <div className="db-notif-empty" role="alert">
                      <span className="type-caption">Couldn&apos;t load notifications.</span>
                      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={fetchNotifications}>
                        Try again
                      </button>
                    </div>
                  ) : notifications.length === 0 ? (
                    <div className="db-notif-empty">
                      <Bell size={20} aria-hidden="true" className="db-notif-empty-icon" />
                      <span className="type-caption">No notifications yet</span>
                    </div>
                  ) : (
                    <ul className="db-notif-list">
                      {notifications.map(n => (
                        <li key={n.id}>
                          <button
                            type="button"
                            className="db-notif-row"
                            data-unread={n.isRead ? "false" : "true"}
                            onClick={() => openNotification(n)}
                          >
                            <span className="db-notif-icon"><NotificationIcon type={n.iconType} /></span>
                            <span className="db-notif-text">
                              <span className="db-notif-title">
                                {n.title}
                                {!n.isRead && <span className="sr-only"> (unread)</span>}
                              </span>
                              <span className="db-notif-message">{n.message}</span>
                              <span className="db-notif-time">
                                {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}
                              </span>
                            </span>
                            {!n.isRead && <span className="db-notif-unread" aria-hidden="true" />}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="db-notif-foot">
                  <Link href="/dashboard/notifications" className="ui-btn ui-btn--ghost ui-btn--sm ui-btn--block" onClick={() => setShowNotifs(false)}>
                    View all notifications
                  </Link>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Account menu */}
        <div className="db-popover-anchor" ref={userRef}>
          <button
            ref={userBtnRef}
            type="button"
            className="db-profile-chip"
            onClick={() => {
              setShowNotifs(false);
              setShowUserMenu(v => !v);
            }}
            aria-label="Account menu"
            aria-haspopup="menu"
            aria-expanded={showUserMenu}
            aria-controls={showUserMenu ? userMenuId : undefined}
          >
            <span className="db-user-avatar" aria-hidden="true">{initial}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>

          <AnimatePresence>
            {showUserMenu && (
              <motion.div
                ref={userMenuRef}
                id={userMenuId}
                role="menu"
                aria-label="Account"
                className="db-popover ui-popover db-account-popover"
                onKeyDown={handleMenuKeys}
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
              >
                <div className="db-account-head" role="presentation">
                  <div className="type-body db-account-name">{user?.name || "User"}</div>
                  <div className="type-caption db-account-email">{user?.email}</div>
                  {user?.roleName && <span className="ui-badge ui-badge--neutral db-account-role">{user.roleName}</span>}
                </div>
                <div className="db-account-group" role="presentation">
                  <Link href="/dashboard/profile" role="menuitem" onClick={() => setShowUserMenu(false)} className="ui-menu-item">
                    <User aria-hidden="true" /> Profile
                  </Link>
                  <Link href="/dashboard/settings" role="menuitem" onClick={() => setShowUserMenu(false)} className="ui-menu-item">
                    <Settings aria-hidden="true" /> Settings
                  </Link>
                </div>
                <div className="db-account-group db-account-group--divided" role="presentation">
                  <button
                    type="button"
                    role="menuitem"
                    className="ui-menu-item ui-menu-item--danger"
                    onClick={() => {
                      setShowUserMenu(false);
                      logout();
                    }}
                  >
                    <LogOut aria-hidden="true" /> Log out
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <HelpModal isOpen={showHelp} onClose={() => setShowHelp(false)} />
    </header>
  );
}

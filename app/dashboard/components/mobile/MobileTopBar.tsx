"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { Bell, ChevronLeft, Search } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { haptic } from "@/lib/mobile";
import { openCommandPalette } from "../CommandPalette";
import { TOPBAR_ACTIONS_ID } from "./TopBarActions";
import { isTabRoot, pageTitle, parentPath } from "./routes";
import { useUnreadCount } from "./unread";

/*
 * The phone's top bar (≤1024px), built like an iPhone navigation bar.
 * At the top of a page it blends into the page. Once you scroll it turns into frosted glass with
 * a hairline, and once the large title has scrolled away the page name appears small beside the
 * logo or back chevron. Right side: page actions (portal slot), search, notifications.
 */

function subscribeScroll(cb: () => void) {
  window.addEventListener("scroll", cb, { passive: true });
  return () => window.removeEventListener("scroll", cb);
}
// 0 = at the top, 1 = scrolled a little, 2 = the large title is under the bar.
const scrollStep = () => (window.scrollY > 52 ? 2 : window.scrollY > 4 ? 1 : 0);
const serverZero = () => 0;

// Pages visited in this tab, so Back can return to the page you came from (like an iPhone
// navigation stack) and only falls back to the parent page when the page was opened directly.
const visited: string[] = [];

export default function MobileTopBar() {
  const pathname = usePathname() ?? "/dashboard";
  const router = useRouter();
  const step = useSyncExternalStore(subscribeScroll, scrollStep, serverZero);
  const unread = useUnreadCount(true);
  const root = isTabRoot(pathname);
  const title = pageTitle(pathname);

  useEffect(() => {
    if (visited[visited.length - 1] === pathname) return;
    if (visited[visited.length - 2] === pathname) visited.pop();
    else visited.push(pathname);
  }, [pathname]);

  const goBack = () => {
    haptic(6);
    if (visited.length > 1 && visited[visited.length - 1] === pathname) router.back();
    else router.push(parentPath(pathname));
  };

  return (
    <header className={step > 0 ? "mtb glass" : "mtb"} data-scrolled={step > 0 ? "true" : "false"}>
      <div className="mtb-row">
        <div className="mtb-left">
          {root ? (
            <Link href="/dashboard" className="mtb-logo press" aria-label="Noviant home">
              <CorelyLogo size={22} />
            </Link>
          ) : (
            <button type="button" className="mtb-back press" onClick={goBack} aria-label="Back">
              <ChevronLeft size={28} strokeWidth={2.4} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="mtb-title" data-shown={step === 2 ? "true" : "false"} aria-hidden="true">
          <span key={pathname}>{title}</span>
        </div>

        <div className="mtb-right">
          <div id={TOPBAR_ACTIONS_ID} className="mtb-actions" />
          <button
            type="button"
            className="mtb-icon-btn press"
            onClick={() => openCommandPalette()}
            aria-label="Search or ask Noviant"
            aria-haspopup="dialog"
          >
            <Search size={20} strokeWidth={2.2} aria-hidden="true" />
          </button>
          <Link
            href="/dashboard/notifications"
            className="mtb-icon-btn press"
            aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
            aria-current={pathname === "/dashboard/notifications" ? "page" : undefined}
          >
            <Bell size={20} strokeWidth={2.2} aria-hidden="true" />
            {unread > 0 && <span className="mtb-dot" aria-hidden="true" />}
          </Link>
        </div>
      </div>
    </header>
  );
}

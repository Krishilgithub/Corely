"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { DEFAULT_SETTINGS_TAB, SETTINGS_TABS } from "./tabs";

export default function SettingsSidebar() {
  const pathname = usePathname();
  const currentTabSlug = pathname.split("/").pop() || DEFAULT_SETTINGS_TAB;

  // The wrapper uses display: contents (see settings-layout.css), so the header
  // spans the full width above the nav and the cards.
  return (
    <div className="settings-sidebar-nav">
      <div className="settings-sidebar-header">
        <PageHeader
          title="Settings"
          subtitle={
            <>
              Settings for the whole workspace. Your name, picture, password and theme are on{" "}
              <Link href="/dashboard/profile" className="settings-inline-link">your profile</Link>.
            </>
          }
        />
      </div>

      <nav className="settings-nav-list" aria-label="Settings sections">
        {SETTINGS_TABS.map((tab) => {
          const isActive = currentTabSlug === tab.slug;
          const Icon = tab.icon;
          return (
            <Link
              key={tab.slug}
              href={`/dashboard/settings/${tab.slug}`}
              className={`settings-nav-item ${isActive ? "active" : ""}`}
              aria-current={isActive ? "page" : undefined}
            >
              <Icon size={16} className="settings-nav-icon" aria-hidden="true" />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import { PageHeader } from "@/components/ui/page-header";
import { DEFAULT_SETTINGS_TAB, SETTINGS_SECTIONS, SETTINGS_TABS } from "./tabs";

/**
 * Computer mini-nav: the tabs grouped under small section titles (Workspace, People & access,
 * Security...). The active tab is a raised pill that glides between items (framer-motion layoutId;
 * no motion with reduced motion). Phones hide this and use SettingsHome instead.
 */
export default function SettingsSidebar() {
  const pathname = usePathname();
  const currentTabSlug = pathname.split("/").pop() || DEFAULT_SETTINGS_TAB;
  const reduce = useReducedMotion();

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
        {SETTINGS_SECTIONS.map((section) => {
          const tabs = SETTINGS_TABS.filter((t) => t.section === section);
          if (tabs.length === 0) return null;
          const headingId = `settings-nav-${section.replace(/\W+/g, "-").toLowerCase()}`;
          return (
            <div key={section} className="settings-nav-section" role="group" aria-labelledby={headingId}>
              <p id={headingId} className="settings-nav-section__title">{section}</p>
              {tabs.map((tab) => {
                const isActive = currentTabSlug === tab.slug;
                const Icon = tab.icon;
                return (
                  <Link
                    key={tab.slug}
                    href={`/dashboard/settings/${tab.slug}`}
                    className={`settings-nav-item ${isActive ? "active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="settings-nav-active"
                        className="settings-nav-active"
                        transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 42, mass: 0.7 }}
                        aria-hidden="true"
                      />
                    )}
                    <Icon size={16} strokeWidth={1.9} className="settings-nav-icon" aria-hidden="true" />
                    <span className="settings-nav-label">{tab.label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

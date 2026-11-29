"use client";

import { SettingsSectionHead, NotAvailableCard } from "./shared";

/** Placeholder until Wave 2 agent B6 builds this tab. Honest: nothing here works yet. */
export default function DataPrivacyTab() {
  return (
    <div className="settings-section">
      <SettingsSectionHead title="Data & privacy" description="Retention, exports and deletion." />
      <NotAvailableCard items={["Retention policies", "Data export", "Workspace deletion"]} />
    </div>
  );
}

"use client";

import { SettingsSectionHead, NotAvailableCard } from "./shared";

/** Placeholder until Wave 2 agent B7 builds this tab. Honest: nothing here works yet. */
export default function BillingTab() {
  return (
    <div className="settings-section">
      <SettingsSectionHead title="Billing" description="Your plan, seats and usage." />
      <NotAvailableCard items={["Plans and checkout", "Invoices", "Usage limits"]} />
    </div>
  );
}

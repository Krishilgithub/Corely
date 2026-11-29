"use client";

import { SettingsSectionHead, NotAvailableCard } from "./shared";

/** Placeholder until Wave 2 agent B5 builds this tab. Honest: nothing here works yet. */
export default function SsoTab() {
  return (
    <div className="settings-section">
      <SettingsSectionHead title="Single sign-on" description="Let people sign in with your identity provider." />
      <NotAvailableCard items={["SAML and OIDC single sign-on", "SCIM user provisioning", "Verified domains"]} />
    </div>
  );
}

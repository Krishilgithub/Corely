"use client";

import Link from "next/link";
import { KeyRound, Mail } from "lucide-react";
import { useIsCompact } from "@/lib/mobile";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { NotAvailableCard, SettingsSectionHead } from "./shared";

export default function SecurityTab() {
  const compact = useIsCompact();

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="Security" description="How people sign in to this workspace." />

      {compact ? (
        <ListGroup
          title="Sign-in"
          footer="Everyone signs in with their email address and password. Each person changes their own password on their profile."
        >
          <ListRow icon={Mail} tone="blue" label="Email and password" value="On" />
          <ListRow icon={KeyRound} tone="slate" label="Change your password" href="/dashboard/profile?tab=security" />
        </ListGroup>
      ) : (
        <div className="ui-card settings-card">
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><KeyRound size={16} /></div>
              <div>
                <p className="settings-row-label">Email and password sign-in</p>
                <p className="settings-row-desc">
                  Everyone signs in with their email address and password. Each person changes their own password on their profile.
                </p>
              </div>
            </div>
            <div className="settings-row-control">
              <Link href="/dashboard/profile?tab=security" className="ui-btn ui-btn--secondary">
                Change your password
              </Link>
            </div>
          </div>
        </div>
      )}

      <NotAvailableCard
        items={[
          "Single sign-on (SAML or OIDC)",
          "SCIM user provisioning",
          "Requiring two-factor authentication",
        ]}
      />
    </div>
  );
}

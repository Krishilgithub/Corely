"use client";

import WorkspaceTab from "./WorkspaceTab";
import MembersTab from "./MembersTab";
import AiTab from "./AiTab";
import SecurityTab from "./SecurityTab";
import ApiKeysTab from "./ApiKeysTab";
import AuditLogTab from "./AuditLogTab";

/** Renders the settings tab for the current URL. Each tab loads its own data. */
export default function SettingsMain({ currentTabSlug }: { currentTabSlug: string }) {
  switch (currentTabSlug) {
    case "members":
      return <MembersTab />;
    case "ai":
      return <AiTab />;
    case "security":
      return <SecurityTab />;
    case "api-keys":
      return <ApiKeysTab />;
    case "audit-logs":
      return <AuditLogTab />;
    default:
      return <WorkspaceTab />;
  }
}

"use client";

import WorkspaceTab from "./WorkspaceTab";
import MembersTab from "./MembersTab";
import AiTab from "./AiTab";
import AnswerQualityTab from "./AnswerQualityTab";
import AdoptionTab from "./AdoptionTab";
import SecurityTab from "./SecurityTab";
import ApiKeysTab from "./ApiKeysTab";
import AuditLogTab from "./AuditLogTab";
import SsoTab from "./SsoTab";
import BillingTab from "./BillingTab";
import DataPrivacyTab from "./DataPrivacyTab";

/** Renders the settings tab for the current URL. Each tab loads its own data. */
export default function SettingsMain({ currentTabSlug }: { currentTabSlug: string }) {
  switch (currentTabSlug) {
    case "members":
      return <MembersTab />;
    case "ai":
      return <AiTab />;
    case "quality":
      return <AnswerQualityTab />;
    case "adoption":
      return <AdoptionTab />;
    case "security":
      return <SecurityTab />;
    case "api-keys":
      return <ApiKeysTab />;
    case "audit-logs":
      return <AuditLogTab />;
    case "sso":
      return <SsoTab />;
    case "billing":
      return <BillingTab />;
    case "data":
      return <DataPrivacyTab />;
    default:
      return <WorkspaceTab />;
  }
}

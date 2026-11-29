import { Bot, Building2, CreditCard, Database, FileClock, Fingerprint, Key, Shield, Users, type LucideIcon } from "lucide-react";
import type { ListTone } from "@/components/ui/list-group";

export interface SettingsTab {
  slug: string;
  label: string;
  icon: LucideIcon;
  /** Phone settings list: which group the row sits in, and its icon tile colour. */
  group: "Workspace" | "Security & access";
  tone: ListTone;
}

/** Workspace-level settings. Personal settings (name, picture, password, theme) live on the Profile page. */
export const SETTINGS_TABS: SettingsTab[] = [
  { slug: "workspace", label: "Workspace", icon: Building2, group: "Workspace", tone: "blue" },
  { slug: "members", label: "Members", icon: Users, group: "Workspace", tone: "green" },
  { slug: "ai", label: "AI", icon: Bot, group: "Workspace", tone: "violet" },
  { slug: "billing", label: "Billing", icon: CreditCard, group: "Workspace", tone: "green" },
  { slug: "data", label: "Data & privacy", icon: Database, group: "Workspace", tone: "teal" },
  { slug: "security", label: "Security", icon: Shield, group: "Security & access", tone: "slate" },
  { slug: "sso", label: "Single sign-on", icon: Fingerprint, group: "Security & access", tone: "blue" },
  { slug: "api-keys", label: "API keys", icon: Key, group: "Security & access", tone: "amber" },
  { slug: "audit-logs", label: "Audit log", icon: FileClock, group: "Security & access", tone: "teal" },
];

export const DEFAULT_SETTINGS_TAB = "workspace";

/**
 * Old tab addresses that were removed, and where they go now. Other pages and
 * saved links may still point at them.
 */
export const LEGACY_SETTINGS_TABS: Record<string, string> = {
  general: "/dashboard/profile",
  notifications: "/dashboard/notifications",
  advanced: "/dashboard/settings/workspace",
  sources: "/dashboard/sources",
};

import { Bot, Building2, FileClock, Key, Shield, Users, type LucideIcon } from "lucide-react";

export interface SettingsTab {
  slug: string;
  label: string;
  icon: LucideIcon;
}

/** Workspace-level settings. Personal settings (name, picture, password, theme) live on the Profile page. */
export const SETTINGS_TABS: SettingsTab[] = [
  { slug: "workspace", label: "Workspace", icon: Building2 },
  { slug: "members", label: "Members", icon: Users },
  { slug: "ai", label: "AI", icon: Bot },
  { slug: "security", label: "Security", icon: Shield },
  { slug: "api-keys", label: "API keys", icon: Key },
  { slug: "audit-logs", label: "Audit log", icon: FileClock },
];

export const DEFAULT_SETTINGS_TAB = "workspace";

/**
 * Old tab addresses that were removed, and where they go now. Other pages and
 * saved links may still point at them.
 */
export const LEGACY_SETTINGS_TABS: Record<string, string> = {
  general: "/dashboard/profile",
  notifications: "/dashboard/notifications",
  billing: "/dashboard/settings/workspace",
  advanced: "/dashboard/settings/workspace",
  sources: "/dashboard/sources",
};

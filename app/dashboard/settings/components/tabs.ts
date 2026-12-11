import { Bot, Building2, CircleDollarSign, CreditCard, Database, FileClock, Fingerprint, Gauge, Key, Shield, ShieldAlert, TrendingUp, Users, type LucideIcon } from "lucide-react";
import type { ListTone } from "@/components/ui/list-group";

/** Section titles of the computer mini-nav, in order. */
export const SETTINGS_SECTIONS = [
  "Workspace",
  "People & access",
  "Security",
  "Billing & usage",
  "Data & compliance",
  "Developers",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsTab {
  slug: string;
  label: string;
  icon: LucideIcon;
  /** Phone settings list: which group the row sits in, and its icon tile colour. */
  group: "Workspace" | "Security & access";
  tone: ListTone;
  /** Computer mini-nav: the titled section the tab sits under. */
  section: SettingsSection;
}

/** Workspace-level settings. Personal settings (name, picture, password, theme) live on the Profile page. */
export const SETTINGS_TABS: SettingsTab[] = [
  { slug: "workspace", label: "Workspace", icon: Building2, group: "Workspace", tone: "blue", section: "Workspace" },
  { slug: "members", label: "Members", icon: Users, group: "Workspace", tone: "green", section: "People & access" },
  { slug: "ai", label: "AI", icon: Bot, group: "Workspace", tone: "violet", section: "Workspace" },
  { slug: "quality", label: "Answer quality", icon: Gauge, group: "Workspace", tone: "amber", section: "Workspace" },
  { slug: "adoption", label: "Adoption", icon: TrendingUp, group: "Workspace", tone: "teal", section: "Workspace" },
  { slug: "billing", label: "Billing", icon: CreditCard, group: "Workspace", tone: "green", section: "Billing & usage" },
  { slug: "budgets", label: "Budgets", icon: CircleDollarSign, group: "Workspace", tone: "amber", section: "Billing & usage" },
  { slug: "data", label: "Data & privacy", icon: Database, group: "Workspace", tone: "teal", section: "Data & compliance" },
  { slug: "security", label: "Security", icon: Shield, group: "Security & access", tone: "slate", section: "Security" },
  { slug: "guardrails", label: "Guardrails", icon: ShieldAlert, group: "Security & access", tone: "slate", section: "Security" },
  { slug: "sso", label: "Single sign-on", icon: Fingerprint, group: "Security & access", tone: "blue", section: "Security" },
  { slug: "api-keys", label: "API keys", icon: Key, group: "Security & access", tone: "slate", section: "Developers" },
  { slug: "audit-logs", label: "Audit log", icon: FileClock, group: "Security & access", tone: "teal", section: "Data & compliance" },
];

/** The tab a settings URL points at ("/dashboard/settings/sso" → the SSO tab). */
export function settingsTabForPath(pathname: string): SettingsTab | undefined {
  const slug = pathname.split("/").filter(Boolean).pop();
  return SETTINGS_TABS.find((t) => t.slug === slug);
}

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

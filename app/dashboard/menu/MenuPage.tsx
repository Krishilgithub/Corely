"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Bot,
  LayoutGrid,
  Bell,
  Brain,
  CheckCircle2,
  ChevronRight,
  FolderKanban,
  HelpCircle,
  Lightbulb,
  LogOut,
  Settings,
  Users,
  Workflow,
  Activity,
} from "lucide-react";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useConfirm } from "@/components/ui/confirm";
import { useTheme } from "@/components/ThemeProvider";
import { apiFetch } from "@/lib/client-api";
import { COMPACT_QUERY, useRefreshHandler } from "@/lib/mobile";
import { switchThemeWithTransition } from "@/lib/theme-transition";
import { useAuth } from "../../lib/auth-context";
import HelpModal from "../components/HelpModal";
import { MobileWorkspaceRows } from "../components/WorkspaceSwitcher";
import { refreshUnread, useUnreadCount } from "../components/mobile/unread";
import { refreshPendingApprovals, usePendingApprovals } from "../approvals/use-pending-approvals";

type Usage = { plan: string; docsIndexed: number; chatsThisMonth: number };
type ThemeChoice = "light" | "dark" | "system";

function initials(name: string | undefined, email: string | undefined) {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email || "U").charAt(0).toUpperCase();
}

/**
 * The phone's Menu tab: every page that is not in the tab bar, as grouped lists,
 * plus the account, workspace plan, theme and sign out. Phones only; desktop goes Home.
 */
export default function MenuPage() {
  const router = useRouter();
  const confirm = useConfirm();
  const { user, workspace, logout, hasPermission } = useAuth();
  const { theme, setTheme } = useTheme();
  const unread = useUnreadCount();
  const pendingApprovals = usePendingApprovals();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // This page is part of the phone shell. On desktop the sidebar does its job.
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_QUERY);
    const check = () => {
      if (!mq.matches) router.replace("/dashboard");
    };
    check();
    mq.addEventListener("change", check);
    return () => mq.removeEventListener("change", check);
  }, [router]);

  const loadUsage = () =>
    apiFetch<Usage>("/api/usage")
      .then(d => {
        if (d && typeof d.docsIndexed === "number") setUsage(d);
      })
      .catch(() => {
        // The plan row just shows the workspace name without counts.
      });

  useEffect(() => {
    void loadUsage();
  }, []);
  useRefreshHandler(() => Promise.all([loadUsage(), refreshUnread(), refreshPendingApprovals()]));

  const chooseTheme = (next: ThemeChoice) => {
    const resolved =
      next === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : next;
    switchThemeWithTransition(resolved, () => setTheme(next));
  };

  const signOut = async () => {
    const ok = await confirm({
      title: "Sign out of Noviant?",
      description: "You will need your email and password to sign back in.",
      confirmLabel: "Sign out",
      tone: "danger",
    });
    if (ok) logout();
  };

  const plan = (usage?.plan || workspace?.plan || "free").replace(/^\w/, c => c.toUpperCase());
  const planHint = usage
    ? `${plan} plan · ${usage.docsIndexed.toLocaleString()} documents · ${usage.chatsThisMonth.toLocaleString()} chats this month`
    : `${plan} plan`;

  const can = (p: string) => hasPermission(p);
  const knowledge = [
    can("projects:read") && { href: "/dashboard/projects", label: "Projects", icon: FolderKanban, tone: "green" as const },
    can("memory:read") && { href: "/dashboard/memory", label: "Memory", icon: Brain, tone: "violet" as const },
    can("insights:read") && { href: "/dashboard/insights", label: "Insights", icon: Lightbulb, tone: "amber" as const },
  ].filter(Boolean) as { href: string; label: string; icon: typeof Brain; tone: "green" | "violet" | "amber" }[];

  return (
    <div className="mmenu">
      <h1 className="mmenu-title">Menu</h1>

      <Link href="/dashboard/profile" className="mmenu-account press" aria-label={`Your profile: ${user?.name || "User"}`}>
        <span className="mmenu-avatar" aria-hidden="true">
          {initials(user?.name, user?.email)}
        </span>
        <span className="mmenu-account-text">
          <span className="mmenu-account-name">{user?.name || "Your profile"}</span>
          {user?.email && <span className="mmenu-account-email">{user.email}</span>}
          {user?.roleName && <span className="ui-badge ui-badge--neutral mmenu-account-role">{user.roleName}</span>}
        </span>
        <ChevronRight className="mmenu-account-chevron" size={18} aria-hidden="true" />
      </Link>

      {knowledge.length > 0 && (
        <ListGroup title="Knowledge">
          {knowledge.map(k => (
            <ListRow key={k.href} href={k.href} icon={k.icon} tone={k.tone} label={k.label} />
          ))}
        </ListGroup>
      )}

      <MobileWorkspaceRows planHint={planHint} />

      <ListGroup title="Workspace">
        {can("sources:read") && <ListRow href="/dashboard/pipeline" icon={Activity} tone="accent" label="Pipeline" />}
        {can("teams:read") && <ListRow href="/dashboard/teams" icon={Users} tone="blue" label="Teams" />}
        {can("projects:read") && <ListRow href="/dashboard/agents" icon={Bot} tone="violet" label="Agents" />}
        {can("projects:read") && <ListRow href="/dashboard/workflows" icon={Workflow} tone="teal" label="Automations" />}
        {can("projects:read") && <ListRow href="/dashboard/catalogue" icon={LayoutGrid} tone="slate" label="Catalogue" />}
        <ListRow
          href="/dashboard/approvals"
          icon={CheckCircle2}
          tone="amber"
          label="Approvals"
          badge={pendingApprovals > 0 ? (pendingApprovals > 99 ? "99+" : pendingApprovals) : undefined}
        />
        <ListRow
          href="/dashboard/notifications"
          icon={Bell}
          tone="red"
          label="Notifications"
          badge={unread > 0 ? (unread > 99 ? "99+" : unread) : undefined}
        />
      </ListGroup>

      <ListGroup title="Account">
        <ListRow href="/dashboard/settings" icon={Settings} tone="slate" label="Settings" />
        <ListRow onClick={() => setHelpOpen(true)} icon={HelpCircle} tone="accent" label="Help & shortcuts" />
      </ListGroup>

      <ListGroup title="Appearance">
        <div className="mmenu-theme">
          <SegmentedControl<ThemeChoice>
            label="Theme"
            fullWidth
            value={theme}
            onChange={chooseTheme}
            segments={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
              { value: "system", label: "System" },
            ]}
          />
        </div>
      </ListGroup>

      <ListGroup>
        <ListRow onClick={signOut} icon={LogOut} tone="red" label="Sign out" destructive chevron={false} />
      </ListGroup>

      <HelpModal isOpen={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

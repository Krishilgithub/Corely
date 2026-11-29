"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { ANSWER_MODELS, normaliseAnswerModel } from "@/lib/llm-models";
import { PageHeader } from "@/components/ui/page-header";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { useAuth } from "@/app/lib/auth-context";
import { initialsOf, MANAGE_MEMBERS } from "./shared";
import { SETTINGS_TABS, type SettingsTab } from "./tabs";

const GROUPS: SettingsTab["group"][] = ["Workspace", "Security & access"];

/** "Claude Haiku 5.5 (faster, lower cost)" → "Claude Haiku 5.5" */
function shortModelLabel(value: unknown): string {
  const model = normaliseAnswerModel(value);
  const label: string = ANSWER_MODELS.find((m) => m.value === model)?.label ?? model;
  return label.replace(/\s*\(.*\)\s*$/, "");
}

/**
 * The phone Settings home: your profile at the top, then the workspace settings as
 * iOS-style grouped rows. Each row shows its current value in grey where that helps.
 */
export default function SettingsHome() {
  const { user, workspace, hasPermission, isLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);
  // The audit log API only answers workspace admins.
  const isAdmin = user?.role === "admin";

  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [memberCount, setMemberCount] = useState<number | null>(null);

  const load = useCallback(async () => {
    const [settings, members] = await Promise.allSettled([
      apiFetch<{ workspace?: { name?: string; settings?: { defaultLlm?: unknown } } }>("/api/settings"),
      canManage ? apiFetch<{ members: unknown[] }>("/api/workspace/members") : Promise.resolve(null),
    ]);
    if (settings.status === "fulfilled") {
      setWorkspaceName(settings.value.workspace?.name || null);
      setModel(shortModelLabel(settings.value.workspace?.settings?.defaultLlm));
    }
    if (members.status === "fulfilled" && members.value) setMemberCount(members.value.members?.length ?? null);
  }, [canManage]);

  useEffect(() => {
    if (!isLoading) load();
  }, [isLoading, load]);

  useRefreshHandler(load);

  const values: Record<string, string | undefined> = {
    workspace: workspaceName ?? workspace?.name ?? undefined,
    members: memberCount !== null ? String(memberCount) : undefined,
    ai: model ?? undefined,
  };

  const visible = SETTINGS_TABS.filter((t) => t.slug !== "audit-logs" || isAdmin);

  return (
    <div className="settings-home">
      <PageHeader title="Settings" />

      {user && (
        <Link href="/dashboard/profile" className="settings-home-profile press">
          <span className="settings-home-avatar" aria-hidden="true">{initialsOf(user.name, user.email)}</span>
          <span className="settings-home-profile__text">
            <span className="settings-home-profile__name">{user.name || user.email}</span>
            <span className="settings-home-profile__email">{user.email}</span>
            <span className="settings-home-profile__hint">Name, picture, password and theme</span>
          </span>
          <ChevronRight size={18} className="ui-list-row__chevron" aria-hidden="true" />
        </Link>
      )}

      {GROUPS.map((group) => {
        const rows = visible.filter((t) => t.group === group);
        if (rows.length === 0) return null;
        return (
          <ListGroup key={group} title={group}>
            {rows.map((t) => (
              <ListRow
                key={t.slug}
                href={`/dashboard/settings/${t.slug}`}
                icon={t.icon}
                tone={t.tone}
                label={t.label}
                value={values[t.slug]}
              />
            ))}
          </ListGroup>
        );
      })}
    </div>
  );
}

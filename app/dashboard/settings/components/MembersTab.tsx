"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Lock, Search, UserMinus, UserPlus, Users } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ErrorState } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { useConfirm } from "@/components/ui/confirm";
import { useAuth } from "@/app/lib/auth-context";
import RolesPanel, { type WorkspaceRole } from "./RolesPanel";
import { formatDate, initialsOf, MANAGE_MEMBERS, SettingsSectionHead, SettingsSkeleton } from "./shared";

interface Member {
  id: string;
  name: string | null;
  email: string;
  avatarUrl: string | null;
  roleId: string | null;
  roleName: string;
  canManageMembers: boolean;
  joinedAt: string;
  isCurrentUser: boolean;
}

function toPermissionList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export default function MembersTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);
  const confirm = useConfirm();

  const [roles, setRoles] = useState<WorkspaceRole[]>([]);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [rolesLoading, setRolesLoading] = useState(true);

  const [members, setMembers] = useState<Member[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [membersLoading, setMembersLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRoles = useCallback(async () => {
    setRolesLoading(true);
    setRolesError(null);
    try {
      const data = await apiFetch<Array<WorkspaceRole & { permissions: unknown }>>("/api/teams/roles");
      setRoles((Array.isArray(data) ? data : []).map((r) => ({ ...r, permissions: toPermissionList(r.permissions) })));
    } catch (err) {
      setRolesError(errorMessage(err));
    } finally {
      setRolesLoading(false);
    }
  }, []);

  const loadMembers = useCallback(async () => {
    setMembersLoading(true);
    setMembersError(null);
    try {
      const data = await apiFetch<{ members: Member[] }>("/api/workspace/members");
      setMembers(data.members || []);
    } catch (err) {
      setMembersError(errorMessage(err));
    } finally {
      setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRoles();
  }, [loadRoles]);

  useEffect(() => {
    if (authLoading) return;
    if (canManage) loadMembers();
    else setMembersLoading(false);
  }, [authLoading, canManage, loadMembers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) => (m.name || "").toLowerCase().includes(q) || m.email.toLowerCase().includes(q) || m.roleName.toLowerCase().includes(q)
    );
  }, [members, query]);

  const memberCounts = useMemo(() => {
    if (!canManage || membersError || membersLoading) return null;
    const counts: Record<string, number> = {};
    roles.forEach((r) => (counts[r.id] = 0));
    members.forEach((m) => {
      if (m.roleId) counts[m.roleId] = (counts[m.roleId] ?? 0) + 1;
    });
    return counts;
  }, [canManage, members, membersError, membersLoading, roles]);

  const displayName = (m: Member) => (m.isCurrentUser ? "you" : m.name || m.email);

  const changeRole = async (member: Member, roleId: string) => {
    const role = roles.find((r) => r.id === roleId);
    if (!role || role.id === member.roleId) return;
    const losesManage = member.canManageMembers && !role.permissions.includes(MANAGE_MEMBERS);

    if (losesManage) {
      const ok = await confirm({
        title: member.isCurrentUser ? "Remove your own admin access?" : `Take admin access away from ${member.name || member.email}?`,
        description: member.isCurrentUser
          ? `The ${role.name} role can't manage members, teams or roles. You'll lose access to this page straight away, and only another admin can undo it.`
          : `The ${role.name} role can't manage members, teams or roles.`,
        confirmLabel: `Change to ${role.name}`,
        tone: "danger",
      });
      if (!ok) return;
    }

    setBusyId(member.id);
    try {
      await apiFetch(`/api/workspace/members/${member.id}`, { method: "PATCH", json: { roleId } });
      toast.success(member.isCurrentUser ? `Your role is now ${role.name}` : `${member.name || member.email} is now ${role.name}`);
      if (member.isCurrentUser) {
        // Your own permissions changed: reload so every page sees the new role.
        window.location.reload();
        return;
      }
      setMembers((prev) =>
        prev.map((m) =>
          m.id === member.id
            ? { ...m, roleId: role.id, roleName: role.name, canManageMembers: role.permissions.includes(MANAGE_MEMBERS) }
            : m
        )
      );
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't change the role. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (member: Member) => {
    const who = member.name || member.email;
    const ok = await confirm({
      title: `Remove ${who} from the workspace?`,
      description: `${who}'s account is deleted and they can no longer sign in. They are also taken out of every team. This can't be undone.`,
      confirmLabel: "Remove member",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(member.id);
    try {
      await apiFetch(`/api/workspace/members/${member.id}`, { method: "DELETE" });
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      toast.success(`Removed ${who} from the workspace`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't remove this member. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  if (authLoading || rolesLoading) return <SettingsSkeleton rows={3} />;

  const roleOptions = roles.map((r) => ({ value: r.id, label: r.name }));

  return (
    <div className="settings-stack">
      <SettingsSectionHead
        title="Members"
        description="Everyone in this workspace, their role, and what each role can do."
      />

      {!canManage ? (
        <div className="ui-card settings-card">
          <EmptyState
            compact
            icon={<Lock />}
            title="Only admins can manage members"
            description="You need a role that can manage teams, members and roles. You can still see who is in each team."
            action={<Link href="/dashboard/teams" className="ui-btn ui-btn--secondary">Go to Teams</Link>}
          />
        </div>
      ) : (
        <section className="ui-card settings-card" aria-labelledby="members-heading">
          <div className="ui-card-header">
            <div className="settings-card-heading">
              <h3 id="members-heading" className="type-heading">Workspace members</h3>
              <p className="type-caption">
                {membersLoading || membersError ? " " : `${members.length} ${members.length === 1 ? "person" : "people"}`}
              </p>
            </div>
            <Link href="/dashboard/teams?invite=1" className="ui-btn ui-btn--primary">
              <UserPlus size={16} aria-hidden="true" /> Invite member
            </Link>
          </div>

          {membersError ? (
            <div className="settings-card-body">
              <ErrorState title="Couldn't load members" message={membersError} onRetry={loadMembers} />
            </div>
          ) : membersLoading ? (
            <div className="settings-card-body settings-skeleton-list" aria-busy="true">
              <span className="sr-only">Loading members…</span>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="ui-skeleton" style={{ height: 44, borderRadius: 8 }} />
              ))}
            </div>
          ) : (
            <>
              <div className="settings-toolbar settings-toolbar--search">
                <div className="settings-search">
                  <Search size={16} className="settings-input-lead-icon" aria-hidden="true" />
                  <input
                    type="search"
                    className="ui-input"
                    placeholder="Search by name, email or role"
                    aria-label="Search members"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              </div>

              {filtered.length === 0 ? (
                <EmptyState
                  compact
                  icon={<Users />}
                  title={query ? "No members match your search" : "No members yet"}
                  description={query ? "Try a different name, email or role." : "Invite someone to get started."}
                />
              ) : (
                <div className="settings-table-scroll">
                  <table className="ui-table settings-table">
                    <thead>
                      <tr>
                        <th scope="col">Member</th>
                        <th scope="col">Role</th>
                        <th scope="col">Joined</th>
                        <th scope="col"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((m) => (
                        <tr key={m.id}>
                          <td>
                            <div className="settings-member">
                              <span className="settings-avatar" aria-hidden="true">{initialsOf(m.name, m.email)}</span>
                              <div className="settings-member__text">
                                <p className="settings-member-name">
                                  {m.name || m.email}
                                  {m.isCurrentUser && <span className="ui-badge ui-badge--neutral settings-you">You</span>}
                                </p>
                                <p className="type-caption settings-member-email">{m.email}</p>
                              </div>
                            </div>
                          </td>
                          <td>
                            {roleOptions.length > 0 ? (
                              <Select
                                size="sm"
                                className="settings-role-select"
                                aria-label={`Role for ${displayName(m)}`}
                                value={m.roleId ?? ""}
                                placeholder={m.roleName}
                                onChange={(v) => changeRole(m, v)}
                                disabled={busyId === m.id}
                                options={roleOptions}
                              />
                            ) : (
                              <span className="ui-badge ui-badge--neutral">{m.roleName}</span>
                            )}
                          </td>
                          <td className="settings-table-muted">
                            <time dateTime={m.joinedAt}>{formatDate(m.joinedAt)}</time>
                          </td>
                          <td className="settings-table-actions">
                            {!m.isCurrentUser && (
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost"
                                onClick={() => remove(m)}
                                disabled={busyId === m.id}
                              >
                                <UserMinus size={16} aria-hidden="true" />
                                <span>Remove<span className="sr-only"> {m.name || m.email}</span></span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="settings-table-note type-caption">
                You can&apos;t remove yourself or the last person who can manage members. People who connected sources must have them disconnected first.
              </p>
            </>
          )}
        </section>
      )}

      <RolesPanel
        roles={roles}
        error={rolesError}
        onRetry={loadRoles}
        memberCounts={memberCounts}
        canManage={canManage}
        onCreated={(role) => setRoles((prev) => [...prev, role])}
      />
    </div>
  );
}

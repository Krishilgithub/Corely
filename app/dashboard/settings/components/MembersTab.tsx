"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Lock, Search, ShieldCheck, UserCheck, UserCog, UserMinus, UserPlus, UserX, Users } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { usePagedList } from "@/components/ui/use-paged-list";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { useConfirm } from "@/components/ui/confirm";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAuth } from "@/app/lib/auth-context";
import RolesPanel, { type WorkspaceRole } from "./RolesPanel";
import InviteMemberDialog from "./InviteMemberDialog";
import { HandoverDialog, ownsAnything, type HandoverAction, type Ownership } from "./HandoverDialog";
import "./controls.css";
import { formatDate, initialsOf, MANAGE_MEMBERS, SettingsSectionHead, SettingsSkeleton } from "./shared";

interface Member {
  id: string;
  name: string | null;
  email: string;
  avatarUrl: string | null;
  roleId: string | null;
  roleName: string;
  canManageMembers: boolean;
  /** "deactivated" members can't sign in to this workspace (ENT-09). */
  status: "active" | "invited" | "deactivated";
  mfaEnabled: boolean;
  joinedAt: string;
  isCurrentUser: boolean;
}

function toPermissionList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Lets a sheet finish closing (and give back its history entry) before the next pop-up opens. */
const afterSheetCloses = (fn: () => void) => window.setTimeout(fn, 120);

export default function MembersTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);
  const confirm = useConfirm();
  const compact = useIsCompact();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [roles, setRoles] = useState<WorkspaceRole[]>([]);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [rolesLoading, setRolesLoading] = useState(true);

  const [members, setMembers] = useState<Member[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [membersLoading, setMembersLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);

  // Phones: tapping a member opens an action sheet; "Change role" swaps it to the role list.
  const [sheetMember, setSheetMember] = useState<Member | null>(null);
  const [sheetMode, setSheetMode] = useState<"actions" | "roles">("actions");

  const loadRoles = useCallback(async (silent = false) => {
    if (!silent) setRolesLoading(true);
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

  const loadMembers = useCallback(async (silent = false) => {
    if (!silent) setMembersLoading(true);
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

  // Pull to refresh (phones): reload quietly, keeping the list on screen.
  useRefreshHandler(() => Promise.all([loadRoles(true), canManage ? loadMembers(true) : null]));

  // /dashboard/settings/members?invite=1 (the phone's Create sheet) opens "Invite member", then
  // drops the param. The address is tidied straight away, before the dialog adds its Back entry.
  const wantsInvite = searchParams.get("invite") === "1";
  useEffect(() => {
    if (!wantsInvite || authLoading) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("invite");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", `${pathname}${rest ? `?${rest}` : ""}`);
    if (canManage) setInviteOpen(true);
    else toast.error("Only people who can manage members can invite someone. Ask a workspace admin.");
  }, [wantsInvite, authLoading, canManage, pathname]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) => (m.name || "").toLowerCase().includes(q) || m.email.toLowerCase().includes(q) || m.roleName.toLowerCase().includes(q)
    );
  }, [members, query]);

  const paged = usePagedList(filtered, { resetKey: query });

  const memberCounts = useMemo(() => {
    // Deactivated people still count against their role (they keep it when reactivated).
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

  // ── Hand over what someone owns before they go ──
  const [handover, setHandover] = useState<{ member: Member; action: HandoverAction; ownership: Ownership } | null>(null);
  const [newOwnerId, setNewOwnerId] = useState("");
  const [handingOver, setHandingOver] = useState(false);
  const owners = useMemo(
    () =>
      members
        .filter((m) => m.status === "active" && m.id !== handover?.member.id)
        .map((m) => ({ id: m.id, label: m.isCurrentUser ? `${m.name || m.email} (you)` : m.name || m.email })),
    [members, handover]
  );

  /** What the member owns, or null when it couldn't be checked (the plain confirm still runs). */
  const loadOwnership = async (member: Member): Promise<Ownership | null> => {
    try {
      return await apiFetch<Ownership>(`/api/workspace/members/${member.id}/handover`);
    } catch {
      return null;
    }
  };

  /** Deactivate or remove, going through the handover dialog when they own anything. */
  const startLeaving = async (member: Member, action: HandoverAction) => {
    setBusyId(member.id);
    const ownership = await loadOwnership(member);
    setBusyId(null);
    if (ownership && ownsAnything(ownership)) {
      setNewOwnerId(members.find((m) => m.isCurrentUser && m.status === "active")?.id ?? "");
      setHandover({ member, action, ownership });
      return;
    }
    if (action === "remove") await remove(member);
    else await setStatus(member, "deactivated");
  };

  const finishHandover = async () => {
    if (!handover) return;
    const { member, action, ownership } = handover;
    setHandingOver(true);
    try {
      if (ownership.automations.length > 0) {
        const res = await apiFetch<{ automations: number }>(`/api/workspace/members/${member.id}/handover`, { method: "POST", json: { toUserId: newOwnerId } });
        const to = owners.find((o) => o.id === newOwnerId)?.label ?? "the new owner";
        toast.success(`${res.automations} ${res.automations === 1 ? "automation" : "automations"} now owned by ${to}`);
      }
      setHandover(null);
      if (action === "remove") await remove(member, true);
      else await setStatus(member, "deactivated", true);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't hand over. Nothing was changed."));
    } finally {
      setHandingOver(false);
    }
  };

  const remove = async (member: Member, confirmed = false) => {
    const who = member.name || member.email;
    const ok = confirmed || await confirm({
      title: `Remove ${who} from the workspace?`,
      description: `${who} loses access to this workspace and is taken out of its teams. If this was their only workspace, their account is deactivated. You can invite them again later.`,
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

  /** Deactivate (signs them out of this workspace and blocks sign-in) or reactivate a member. */
  const setStatus = async (member: Member, next: "active" | "deactivated", confirmed = false) => {
    const who = member.name || member.email;
    if (next === "deactivated" && !confirmed) {
      const ok = await confirm({
        title: `Deactivate ${who}?`,
        description: `${who} is signed out of this workspace right away and can't use it until someone reactivates them. Their data, teams and sources stay as they are.`,
        confirmLabel: "Deactivate",
        tone: "danger",
      });
      if (!ok) return;
    }
    setBusyId(member.id);
    try {
      await apiFetch(`/api/workspace/members/${member.id}`, { method: "PATCH", json: { status: next } });
      setMembers((prev) => prev.map((m) => (m.id === member.id ? { ...m, status: next } : m)));
      toast.success(next === "deactivated" ? `Deactivated ${who}` : `Reactivated ${who}`);
    } catch (err) {
      toast.error(errorMessage(err, next === "deactivated" ? "Couldn't deactivate this member." : "Couldn't reactivate this member."));
    } finally {
      setBusyId(null);
    }
  };

  const openSheet = (m: Member) => {
    setSheetMode("actions");
    setSheetMember(m);
  };
  const closeSheet = () => setSheetMember(null);

  const invite = (
    <InviteMemberDialog
      open={inviteOpen}
      onClose={() => setInviteOpen(false)}
      roles={roles}
      onInvited={() => loadMembers(true)}
    />
  );

  const handoverDialog = handover && (
    <HandoverDialog
      open
      action={handover.action}
      who={handover.member.name || handover.member.email}
      ownership={handover.ownership}
      owners={owners}
      newOwnerId={newOwnerId}
      onNewOwnerChange={setNewOwnerId}
      busy={handingOver}
      onCancel={() => !handingOver && setHandover(null)}
      onConfirm={() => void finishHandover()}
    />
  );

  if (authLoading || rolesLoading) return <SettingsSkeleton rows={3} />;

  const roleOptions = roles.map((r) => ({ value: r.id, label: r.name }));
  const head = (
    <SettingsSectionHead
      title="Members"
      description="Everyone in this workspace, their role, and what each role can do."
    />
  );
  const noAccess = (
    <div className="ui-card settings-card">
      <EmptyState
        compact
        icon={<Lock />}
        title="Only admins can manage members"
        description="You need a role that can manage teams, members and roles. You can still see who is in each team."
        action={<Link href="/dashboard/teams" className="ui-btn ui-btn--secondary">Go to Teams</Link>}
      />
    </div>
  );
  const rolesPanel = (
    <RolesPanel
      roles={roles}
      error={rolesError}
      onRetry={() => loadRoles()}
      memberCounts={memberCounts}
      canManage={canManage}
      onCreated={(role) => setRoles((prev) => [...prev, role])}
      onUpdated={(role) => {
        setRoles((prev) => prev.map((r) => (r.id === role.id ? role : r)));
        setMembers((prev) => prev.map((m) => (m.roleId === role.id ? { ...m, roleName: role.name, canManageMembers: role.permissions.includes(MANAGE_MEMBERS) } : m)));
      }}
      onDeleted={(id) => setRoles((prev) => prev.filter((r) => r.id !== id))}
    />
  );

  // ── Phones: search, invite, then members as rows that open an action sheet ──
  if (compact) {
    const sheetRole = sheetMember ? roles.find((r) => r.id === sheetMember.roleId) : undefined;
    return (
      <div className="settings-stack">
        {head}

        {!canManage ? (
          noAccess
        ) : membersError ? (
          <ErrorState title="Couldn't load members" message={membersError} onRetry={() => loadMembers()} />
        ) : (
          <>
            <div className="settings-mobile-actions">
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
              <button type="button" className="ui-btn ui-btn--primary press" onClick={() => setInviteOpen(true)}>
                <UserPlus size={16} aria-hidden="true" /> Invite member
              </button>
            </div>

            {membersLoading ? (
              <div className="ui-list-group__card settings-loading-rows" aria-busy="true">
                <span className="sr-only">Loading members…</span>
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="ui-skeleton" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <div className="ui-card settings-card">
                <EmptyState
                  compact
                  icon={<Users />}
                  title={query ? "No members match your search" : "No members yet"}
                  description={query ? "Try a different name, email or role." : "Invite someone to get started."}
                />
              </div>
            ) : (
              <ListGroup
                title={query ? `${filtered.length} of ${members.length} people` : `${members.length} ${members.length === 1 ? "person" : "people"}`}
                footer="Deactivated people can't sign in to this workspace. You can't deactivate or remove yourself or the last person who can manage members, and people who connected sources must disconnect them before removal."
              >
                {paged.pageRows.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="ui-list-row ui-list-row--action press settings-member-row"
                    onClick={() => openSheet(m)}
                    disabled={busyId === m.id}
                    aria-label={`${m.name || m.email}, ${m.roleName}. Open actions`}
                  >
                    <span className="settings-avatar" aria-hidden="true">{initialsOf(m.name, m.email)}</span>
                    <span className="ui-list-row__main">
                      <span className="ui-list-row__text">
                        <span className="settings-member-row__name">
                          <span className="ui-list-row__label">{m.name || m.email}</span>
                          {m.isCurrentUser && <span className="ui-badge ui-badge--neutral settings-you">You</span>}
                        </span>
                        <span className="ui-list-row__hint">{m.email}</span>
                        <span className="ui-list-row__hint">
                          {m.status === "deactivated" ? "Deactivated" : `Joined ${formatDate(m.joinedAt)}`}
                          {m.mfaEnabled ? " · 2FA on" : ""}
                        </span>
                      </span>
                      <span className="ui-list-row__value">
                        {m.status === "deactivated" ? (
                          <span className="ui-badge ui-badge--warning">Deactivated</span>
                        ) : (
                          <span className="ui-badge ui-badge--neutral">{m.roleName}</span>
                        )}
                      </span>
                    </span>
                  </button>
                ))}
              </ListGroup>
            )}
            {!membersLoading && !membersError && filtered.length > 0 && (
              <div className="settings-pagination settings-pagination--bare">
                <Pagination {...paged.pagination} noun="people" />
              </div>
            )}
          </>
        )}

        {rolesPanel}
        {invite}
        {handoverDialog}

        <Dialog
          open={sheetMember !== null}
          onClose={closeSheet}
          size="sm"
          title={sheetMode === "roles" ? "Change role" : sheetMember?.name || sheetMember?.email || "Member"}
          description={
            sheetMode === "roles"
              ? `Pick a role for ${sheetMember ? displayName(sheetMember) : "this member"}.`
              : sheetMember?.email
          }
        >
          {sheetMember && sheetMode === "actions" && (
            <>
              <p className="settings-sheet-meta">
                {sheetMember.roleName} · Joined {formatDate(sheetMember.joinedAt)}
                {sheetRole?.description ? ` · ${sheetRole.description}` : ""}
              </p>
              <div className="ui-list-group__card settings-sheet-list" style={{ marginTop: 12 }}>
                {roleOptions.length > 0 && (
                  <ListRow
                    icon={UserCog}
                    tone="blue"
                    label="Change role"
                    value={sheetMember.roleName}
                    onClick={() => setSheetMode("roles")}
                  />
                )}
                {!sheetMember.isCurrentUser && (
                  <ListRow
                    icon={sheetMember.status === "deactivated" ? UserCheck : UserX}
                    tone={sheetMember.status === "deactivated" ? "green" : "amber"}
                    label={sheetMember.status === "deactivated" ? "Reactivate" : "Deactivate"}
                    chevron={false}
                    onClick={() => {
                      const m = sheetMember;
                      closeSheet();
                      afterSheetCloses(() => (m.status === "deactivated" ? setStatus(m, "active") : startLeaving(m, "deactivate")));
                    }}
                  />
                )}
                {!sheetMember.isCurrentUser && (
                  <ListRow
                    icon={UserMinus}
                    tone="red"
                    label="Remove from workspace"
                    destructive
                    chevron={false}
                    onClick={() => {
                      const m = sheetMember;
                      closeSheet();
                      afterSheetCloses(() => startLeaving(m, "remove"));
                    }}
                  />
                )}
              </div>
              {sheetMember.isCurrentUser && (
                <p className="settings-sheet-note">You can&apos;t remove yourself. Another admin can.</p>
              )}
            </>
          )}
          {sheetMember && sheetMode === "roles" && (
            <div className="ui-list-group__card settings-sheet-list" role="list">
              {roles.map((r) => {
                const selected = r.id === sheetMember.roleId;
                return (
                  <ListRow
                    key={r.id}
                    label={r.name}
                    hint={r.description || undefined}
                    chevron={false}
                    value={selected ? <span className="settings-sheet-check">Current</span> : undefined}
                    onClick={() => {
                      const m = sheetMember;
                      closeSheet();
                      if (!selected) afterSheetCloses(() => changeRole(m, r.id));
                    }}
                  />
                );
              })}
            </div>
          )}
        </Dialog>
      </div>
    );
  }

  // ── Computers: the card with the members table ──
  return (
    <div className="settings-stack">
      {head}

      {!canManage ? (
        noAccess
      ) : (
        <section className="ui-card settings-card" aria-labelledby="members-heading">
          <div className="ui-card-header">
            <div className="settings-card-heading">
              <h3 id="members-heading" className="type-heading">Workspace members</h3>
              <p className="type-caption">
                {membersLoading || membersError ? " " : `${members.length} ${members.length === 1 ? "person" : "people"}`}
              </p>
            </div>
            <Link href="/dashboard/teams?invite=1" className="ui-btn ui-btn--primary">
              <UserPlus size={16} aria-hidden="true" /> Invite member
            </Link>
          </div>

          {membersError ? (
            <div className="settings-card-body">
              <ErrorState title="Couldn't load members" message={membersError} onRetry={() => loadMembers()} />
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
                <div className="settings-table-scroll" tabIndex={0} role="region" aria-label="Members">
                  <table className="ui-table settings-table">
                    <thead>
                      <tr>
                        <th scope="col">Member</th>
                        <th scope="col">Role</th>
                        <th scope="col">Status</th>
                        <th scope="col">Joined</th>
                        <th scope="col"><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.pageRows.map((m) => (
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
                          <td>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              {m.status === "deactivated" ? (
                                <StatusBadge tone="warning">Deactivated</StatusBadge>
                              ) : (
                                <StatusBadge tone="success">Active</StatusBadge>
                              )}
                              {m.mfaEnabled && (
                                <span className="ui-badge ui-badge--info" title="Two-factor authentication is on" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                  <ShieldCheck size={12} aria-hidden="true" /> 2FA
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="settings-table-muted">
                            <time dateTime={m.joinedAt}>{formatDate(m.joinedAt)}</time>
                          </td>
                          <td className="settings-table-actions">
                            {!m.isCurrentUser && (
                              <button
                                type="button"
                                className="ui-icon-btn settings-member-action"
                                title={m.status === "deactivated" ? "Reactivate" : "Deactivate"}
                                onClick={() => (m.status === "deactivated" ? setStatus(m, "active") : startLeaving(m, "deactivate"))}
                                disabled={busyId === m.id}
                              >
                                {m.status === "deactivated" ? <UserCheck size={16} aria-hidden="true" /> : <UserX size={16} aria-hidden="true" />}
                                <span className="sr-only">{m.status === "deactivated" ? "Reactivate" : "Deactivate"} {m.name || m.email}</span>
                              </button>
                            )}
                            {!m.isCurrentUser && (
                              <button
                                type="button"
                                className="ui-icon-btn settings-member-action settings-danger-ghost"
                                title="Remove from workspace"
                                onClick={() => startLeaving(m, "remove")}
                                disabled={busyId === m.id}
                              >
                                <UserMinus size={16} aria-hidden="true" />
                                <span className="sr-only">Remove {m.name || m.email}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {filtered.length > 0 && (
                <div className="settings-pagination">
                  <Pagination {...paged.pagination} noun="people" />
                </div>
              )}
              <p className="settings-table-note type-caption">
                Deactivated people are signed out and can&apos;t use this workspace until reactivated. You can&apos;t deactivate or remove yourself or the last person who can manage members; people who connected sources must disconnect them before removal.
              </p>
            </>
          )}
        </section>
      )}

      {rolesPanel}
      {invite}
      {handoverDialog}
    </div>
  );
}

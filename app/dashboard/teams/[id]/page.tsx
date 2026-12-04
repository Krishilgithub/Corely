"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "../../../lib/auth-context";
import { ArrowLeft, Trash2, Info, Mail, MoreHorizontal, Pencil, Search, Shield, UserMinus, UserPlus, Users } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { usePagedList } from "@/components/ui/use-paged-list";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../../components/mobile/TopBarActions";
import { ActionSheet, MoreButton } from "@/app/dashboard/components/mobile/ActionSheet";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar, AvatarStack } from "../components/AvatarStack";
import "../teams.css";

interface TeamMember {
  id: string;
  name: string | null;
  email: string;
  role: string;
  workspaceRole?: { name: string } | null;
}

interface TeamDetail {
  id: string;
  name: string;
  focus: string;
  createdAt: string;
  users: TeamMember[];
  members: number;
}

interface WorkspaceMember {
  id: string;
  name: string | null;
  email: string;
  roleName: string;
}

/** Two-letter initials, e.g. "Design Operations" → "DO". */
const initialsOf = (name?: string | null) => {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "T";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
};

export default function TeamDetailsPage() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const { hasPermission, user: currentUser } = useAuth();
  const canManage = hasPermission("teams:manage");
  const confirm = useConfirm();
  const compact = useIsCompact();
  const [teamSheet, setTeamSheet] = useState(false);
  const [memberSheet, setMemberSheet] = useState<TeamMember | null>(null);

  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);

  // Edit dialog
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editFocus, setEditFocus] = useState("");
  const [editSubmitted, setEditSubmitted] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Add members dialog
  const [addOpen, setAddOpen] = useState(false);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([]);
  const [wsLoading, setWsLoading] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [pickQuery, setPickQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);

  const fetchTeam = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    try {
      const data = await apiFetch<TeamDetail>(`/api/teams/${id}`);
      setTeam(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setNotFound(true);
      else setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchTeam();
  }, [fetchTeam]);

  // Pull to refresh reloads quietly, without swapping the page for the loading skeleton.
  useRefreshHandler(async () => {
    try {
      setTeam(await apiFetch<TeamDetail>(`/api/teams/${id}`));
    } catch (err) {
      toast.error("Couldn't refresh this team", { description: errorMessage(err) });
    }
  });

  const fetchWorkspaceMembers = useCallback(async () => {
    setWsLoading(true);
    setWsError(null);
    try {
      const data = await apiFetch<{ members: WorkspaceMember[] }>("/api/workspace/members");
      setWorkspaceMembers(data.members || []);
    } catch (err) {
      setWsError(errorMessage(err));
    } finally {
      setWsLoading(false);
    }
  }, []);

  // ── Delete team ──
  const handleDeleteTeam = async () => {
    if (!team) return;
    const ok = await confirm({
      title: `Delete ${team.name}?`,
      description: "The team is deleted. Its members keep their accounts, and projects linked to it stay but lose the link. This can't be undone.",
      confirmLabel: "Delete team",
      tone: "danger",
    });
    if (!ok) return;
    setIsDeleting(true);
    try {
      await apiFetch(`/api/teams/${id}`, { method: "DELETE" });
      toast.success(`Deleted ${team.name}`);
      router.push("/dashboard/teams");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't delete the team. Try again."));
      setIsDeleting(false);
    }
  };

  // ── Remove member ──
  const handleRemoveMember = async (member: TeamMember) => {
    if (!team) return;
    const who = member.name || member.email;
    const ok = await confirm({
      title: `Remove ${who} from ${team.name}?`,
      description: "They stay in the workspace. You can add them back later.",
      confirmLabel: "Remove from team",
      tone: "danger",
    });
    if (!ok) return;
    setRemovingMemberId(member.id);
    try {
      await apiFetch(`/api/teams/${id}/members/${member.id}`, { method: "DELETE" });
      setTeam((prev) =>
        prev ? { ...prev, users: prev.users.filter((u) => u.id !== member.id), members: Math.max(0, prev.members - 1) } : prev
      );
      toast.success(`Removed ${who} from ${team.name}`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't remove this member. Try again."));
    } finally {
      setRemovingMemberId(null);
    }
  };

  // ── Edit team ──
  const openEdit = () => {
    if (!team) return;
    setEditName(team.name);
    setEditFocus(team.focus === "General" ? "" : team.focus || "");
    setEditSubmitted(false);
    setEditOpen(true);
  };
  const editNameError = editSubmitted && !editName.trim() ? "Enter a team name." : null;

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditSubmitted(true);
    if (!editName.trim()) return;
    setSavingEdit(true);
    try {
      const updated = await apiFetch<{ name: string; focus: string }>(`/api/teams/${id}`, {
        method: "PATCH",
        json: { name: editName.trim(), focus: editFocus.trim() },
      });
      setTeam((prev) => (prev ? { ...prev, name: updated.name, focus: updated.focus } : prev));
      toast.success("Team details saved");
      setEditOpen(false);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save the team. Try again."));
    } finally {
      setSavingEdit(false);
    }
  };

  // ── Add members ──
  const openAdd = () => {
    setPicked([]);
    setPickQuery("");
    setAddOpen(true);
    fetchWorkspaceMembers();
  };

  const candidates = useMemo(() => {
    const inTeam = new Set((team?.users || []).map((u) => u.id));
    const q = pickQuery.trim().toLowerCase();
    return workspaceMembers
      .filter((m) => !inTeam.has(m.id))
      .filter((m) => !q || (m.name || "").toLowerCase().includes(q) || m.email.toLowerCase().includes(q));
  }, [workspaceMembers, team, pickQuery]);

  const teamUsers = useMemo(() => team?.users ?? [], [team]);
  const paged = usePagedList(teamUsers);

  const everyoneInTeam = !wsLoading && !wsError && workspaceMembers.length > 0 &&
    workspaceMembers.every((m) => (team?.users || []).some((u) => u.id === m.id));

  const addMembers = async () => {
    if (picked.length === 0) return;
    setAdding(true);
    try {
      await apiFetch(`/api/teams/${id}/members`, { method: "POST", json: { userIds: picked } });
      toast.success(`Added ${picked.length} ${picked.length === 1 ? "person" : "people"} to ${team?.name ?? "the team"}`);
      setAddOpen(false);
      fetchTeam();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't add these people. Try again."));
    } finally {
      setAdding(false);
    }
  };

  if (loading) {
    return (
      <main className="db-content tm-page" aria-busy="true">
        <span className="sr-only">Loading team…</span>
        <div className="ui-skeleton" style={{ width: 200, maxWidth: "100%", height: 40, borderRadius: 8 }} />
        <div className="ui-skeleton" style={{ width: "100%", height: 300, borderRadius: 16 }} />
      </main>
    );
  }

  if (notFound || loadError || !team) {
    return (
      <main className="db-content tm-page">
        <Link href="/dashboard/teams" className="ui-btn ui-btn--ghost ui-btn--sm tm-back">
          <ArrowLeft size={16} aria-hidden="true" />
          Back to teams
        </Link>
        {notFound ? (
          <div className="ui-card">
            <EmptyState
              icon={<Users />}
              title="Team not found"
              description="It may have been deleted, or it belongs to another workspace."
              action={<Link href="/dashboard/teams" className="ui-btn ui-btn--secondary">See all teams</Link>}
            />
          </div>
        ) : (
          <ErrorState title="Couldn't load this team" message={loadError ?? undefined} onRetry={fetchTeam} />
        )}
      </main>
    );
  }

  return (
    <main className="db-content tm-page">
      {/* ── Identity header ── */}
      <PageHeader
        className="tm-detail-header"
        breadcrumbs={compact ? undefined : [{ label: "Teams", href: "/dashboard/teams" }, { label: team.name }]}
        icon={<span className="tm-tile tm-tile--xl" aria-hidden="true">{initialsOf(team.name)}</span>}
        title={team.name}
        description={
          <span className="tm-identity__meta">
            <span className="ui-badge ui-badge--neutral">{team.focus || "General"}</span>
            {team.users.length > 0 && <AvatarStack people={team.users} max={5} size="sm" />}
            <span>
              {team.users.length} member{team.users.length === 1 ? "" : "s"}
            </span>
            {team.createdAt && (
              <>
                <span className="tm-identity__sep" aria-hidden="true">·</span>
                <span>Created {new Date(team.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
              </>
            )}
          </span>
        }
        actions={canManage && !compact ? (
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={openEdit}>
              <Pencil size={16} aria-hidden="true" />
              Edit team
            </button>
            <button type="button" className="ui-btn ui-btn--destructive" onClick={handleDeleteTeam} disabled={isDeleting}>
              <Trash2 size={16} aria-hidden="true" />
              {isDeleting ? "Deleting…" : "Delete team"}
            </button>
          </>
        ) : undefined}
      />
      {canManage && compact && (
        <TopBarActions>
          <MoreButton label="Team actions" onClick={() => setTeamSheet(true)} />
        </TopBarActions>
      )}

      <div className="tm-detail-grid">
        {/* Members List */}
        <section className="tm-section" aria-labelledby="team-members-heading">
          <div className="tm-section__head">
            <h2 id="team-members-heading" className="type-heading">Team members</h2>
            {canManage && (
              <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={openAdd}>
                <UserPlus size={16} aria-hidden="true" />
                Add members
              </button>
            )}
          </div>
          {team.users.length > 0 && compact ? (
            <div className="ui-list-group__card tm-mlist">
              {paged.pageRows.map((member) => {
                const removable = canManage && member.id !== currentUser?.id;
                const body = (
                  <>
                    <Avatar person={member} size="lg" />
                    <span className="ui-list-row__main">
                      <span className="ui-list-row__text">
                        <span className="ui-list-row__label">
                          {member.name || "Unnamed member"}
                          {member.id === currentUser?.id && <span className="tm-you"> (you)</span>}
                        </span>
                        <span className="ui-list-row__hint">{member.email}</span>
                      </span>
                      <span className="ui-list-row__value">{member.workspaceRole?.name || member.role}</span>
                      {removable && <MoreHorizontal className="ui-list-row__chevron" size={18} aria-hidden="true" />}
                    </span>
                  </>
                );
                return removable ? (
                  <button
                    key={member.id}
                    type="button"
                    className="ui-list-row ui-list-row--action press"
                    onClick={() => setMemberSheet(member)}
                    disabled={removingMemberId === member.id}
                    aria-haspopup="dialog"
                  >
                    {body}
                  </button>
                ) : (
                  <div key={member.id} className="ui-list-row">{body}</div>
                );
              })}
            </div>
          ) : team.users.length > 0 ? (
            <div className="ui-table-wrap">
              <table className="ui-table" style={{ minWidth: 560 }}>
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col">Email</th>
                    <th scope="col">Workspace role</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {paged.pageRows.map((member) => (
                    <tr key={member.id}>
                      <td>
                        <div className="tm-member-cell">
                          <Avatar person={member} />
                          <span className="tm-member-name">
                            {member.name || "Unnamed member"}
                            {member.id === currentUser?.id && <span className="tm-you"> (you)</span>}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="tm-email-cell">
                          <Mail size={14} aria-hidden="true" />
                          {member.email}
                        </span>
                      </td>
                      <td>
                        <span className="ui-badge ui-badge--neutral">
                          <Shield size={12} aria-hidden="true" />
                          {member.workspaceRole?.name || member.role}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {canManage && member.id !== currentUser?.id && (
                          <button
                            type="button"
                            className="ui-icon-btn ui-icon-btn--sm tm-remove-btn"
                            onClick={() => handleRemoveMember(member)}
                            disabled={removingMemberId === member.id}
                            aria-label={`Remove ${member.name || member.email} from team`}
                            title="Remove from team"
                          >
                            <UserMinus size={16} aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="ui-card">
              <EmptyState
                compact
                icon={<Users />}
                title="No members yet"
                description={canManage ? "Add people from your workspace to this team." : "Nobody has been added to this team yet."}
                action={
                  canManage ? (
                    <button type="button" className="ui-btn ui-btn--secondary" onClick={openAdd}>
                      <UserPlus size={16} aria-hidden="true" /> Add members
                    </button>
                  ) : undefined
                }
              />
            </div>
          )}
          {teamUsers.length > 0 && <Pagination {...paged.pagination} noun="members" />}
        </section>

        {/* Sidebar */}
        <div className="tm-sidebar">
          {/* Health, knowledge and activity are not measured, so no scores are shown. */}
          <div className="tm-note">
            <Info size={16} aria-hidden="true" />
            <div>
              <div className="tm-note__title">
                Team metrics <span className="ui-badge ui-badge--neutral">Not measured yet</span>
              </div>
              <div className="tm-note__text">
                Health score, knowledge coverage and activity are not measured yet, so they are not shown here.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Phone action sheets ── */}
      {compact && canManage && (
        <>
          <ActionSheet
            open={teamSheet}
            onClose={() => setTeamSheet(false)}
            title={team.name}
            actions={[
              { label: "Edit team", icon: Pencil, tone: "blue", onSelect: openEdit },
              { label: "Add members", icon: UserPlus, tone: "accent", onSelect: openAdd },
              { label: "Delete team", icon: Trash2, tone: "red", destructive: true, onSelect: handleDeleteTeam },
            ]}
          />
          <ActionSheet
            open={memberSheet !== null}
            onClose={() => setMemberSheet(null)}
            title={memberSheet?.name || memberSheet?.email || "Member"}
            description={memberSheet ? `${memberSheet.email} · ${memberSheet.workspaceRole?.name || memberSheet.role}` : undefined}
            actions={
              memberSheet
                ? [
                    { label: "Email", hint: memberSheet.email, icon: Mail, tone: "blue", onSelect: () => { window.location.href = `mailto:${memberSheet.email}`; } },
                    { label: `Remove from ${team.name}`, icon: UserMinus, tone: "red", destructive: true, onSelect: () => handleRemoveMember(memberSheet) },
                  ]
                : []
            }
          />
        </>
      )}

      {/* ── Edit team dialog ── */}
      <Dialog
        open={editOpen}
        onClose={() => !savingEdit && setEditOpen(false)}
        dismissible={!savingEdit}
        title="Edit team"
        size="sm"
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setEditOpen(false)} disabled={savingEdit}>
              Cancel
            </button>
            <button type="submit" form="edit-team-form" className="ui-btn ui-btn--primary" disabled={savingEdit}>
              {savingEdit ? "Saving…" : "Save changes"}
            </button>
          </>
        }
      >
        <form id="edit-team-form" className="tm-form" onSubmit={saveEdit} noValidate>
          <div>
            <label htmlFor="edit-team-name" className="tm-field-label">Team name</label>
            <input
              id="edit-team-name"
              type="text"
              className="ui-input"
              value={editName}
              maxLength={100}
              onChange={(e) => setEditName(e.target.value)}
              aria-invalid={editNameError ? true : undefined}
              aria-describedby={editNameError ? "edit-team-name-error" : undefined}
            />
            {editNameError && <p id="edit-team-name-error" className="tm-field-error" role="alert">{editNameError}</p>}
          </div>
          <div>
            <label htmlFor="edit-team-focus" className="tm-field-label">
              Key focus <span className="tm-field-hint">(optional)</span>
            </label>
            <input
              id="edit-team-focus"
              type="text"
              className="ui-input"
              value={editFocus}
              maxLength={100}
              placeholder="e.g. User Research"
              onChange={(e) => setEditFocus(e.target.value)}
            />
          </div>
        </form>
      </Dialog>

      {/* ── Add members dialog ── */}
      <Dialog
        open={addOpen}
        onClose={() => !adding && setAddOpen(false)}
        dismissible={!adding}
        title={`Add members to ${team.name}`}
        description="Pick people who are already in this workspace. To add someone new, invite them from the Teams page first."
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setAddOpen(false)} disabled={adding}>
              Cancel
            </button>
            <button type="button" className="ui-btn ui-btn--primary" onClick={addMembers} disabled={adding || picked.length === 0}>
              {adding ? "Adding…" : picked.length > 0 ? `Add ${picked.length} ${picked.length === 1 ? "person" : "people"}` : "Add to team"}
            </button>
          </>
        }
      >
        {wsError ? (
          <ErrorState compact title="Couldn't load workspace members" message={wsError} onRetry={fetchWorkspaceMembers} />
        ) : wsLoading ? (
          <div className="tm-pick-list" aria-busy="true">
            <span className="sr-only">Loading members…</span>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="ui-skeleton" style={{ height: 44, borderRadius: 8 }} />
            ))}
          </div>
        ) : everyoneInTeam ? (
          <EmptyState compact icon={<Users />} title="Everyone is already in this team" description="Invite someone new from the Teams page." />
        ) : (
          <div className="tm-form">
            <div className="tm-search">
              <Search size={16} className="tm-search__icon" aria-hidden="true" />
              <input
                type="search"
                className="ui-input"
                placeholder="Search by name or email"
                aria-label="Search workspace members"
                value={pickQuery}
                onChange={(e) => setPickQuery(e.target.value)}
              />
            </div>
            {candidates.length === 0 ? (
              <p className="type-caption tm-muted">Nobody matches that search.</p>
            ) : (
              <fieldset className="tm-fieldset">
                <legend className="sr-only">Workspace members</legend>
                <ul className="tm-pick-list">
                  {candidates.map((m) => {
                    const checked = picked.includes(m.id);
                    return (
                      <li key={m.id}>
                        <label className={`tm-pick ${checked ? "is-selected" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setPicked((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id)))
                            }
                          />
                          <span className="tm-tile tm-tile--sm" aria-hidden="true">
                            {(m.name || m.email).charAt(0).toUpperCase()}
                          </span>
                          <span className="tm-pick__text">
                            <span className="tm-pick__name">{m.name || m.email}</span>
                            <span className="type-caption">{m.email} · {m.roleName}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            )}
          </div>
        )}
      </Dialog>
    </main>
  );
}

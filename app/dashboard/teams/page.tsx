"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { useAuth } from "../../lib/auth-context";
import { toast } from "sonner";
import {
  Users,
  UserX,
  List,
  Grid,
  ChevronRight,
  Download,
  Plus,
  Shield,
  UserPlus,
  CheckCircle2,
  AlertTriangle,
  Info,
  Copy,
  Crown,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../components/mobile/TopBarActions";
import { ActionSheet, MoreButton } from "@/app/dashboard/components/mobile/ActionSheet";
import { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "@/components/ui/page-header";
import { MoreMenu } from "@/components/ui/more-menu";
import { StatusBadge } from "@/components/ui/status-badge";
import { StatTile } from "@/components/ui/stat-tile";
import { trackSpotlight } from "@/components/ui/fx";
import { AvatarStack } from "./components/AvatarStack";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { UrlParamSync } from "../components/UrlParamSync";
import "./teams.css";

// ── Types ────────────────────────────────────────────────────────────────────

interface TeamRow {
  id: string;
  name: string;
  focus: string;
  createdAt: string;
  members: number;
  users: { id: string; name: string | null; email: string }[];
}

interface RoleOption {
  id: string;
  name: string;
}

/** Result of an invite, from POST /api/teams/members. */
interface InviteResult {
  email: string;
  emailSent: boolean;
  temporaryPassword: string | null;
}

// ── Components ───────────────────────────────────────────────────────────────

/** Two-letter initials for the team tile, e.g. "Design Operations" → "DO". */
const initialsOf = (name?: string) => {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "T";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
};

/** Initials tile that stands for a team. A squircle, never round (people are round). */
const TeamTile = ({ name, size }: { name?: string; size?: "sm" | "lg" | "xl" }) => (
  <span className={`tm-tile${size ? ` tm-tile--${size}` : ""}`} aria-hidden="true">
    {initialsOf(name)}
  </span>
);

/** Loading placeholder that works in light and dark mode. */
const Skel = ({ w = "100%", h = 16, r = 6 }: { w?: number | string; h?: number | string; r?: number | string }) => (
  <div className="ui-skeleton" style={{ width: w, height: h, borderRadius: r }} />
);

const ITEMS_PER_PAGE = 8;
// ?members=none lists the teams with no members (the "Teams with no members" tile links to it).
type MembersFilter = "all" | "none";
const MEMBERS_FILTERS: MembersFilter[] = ["all", "none"];

export default function TeamsPage() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission("teams:manage");
  const compact = useIsCompact();
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);

  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Layout, search, pagination
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [searchQuery, setSearchQuery] = useState("");
  const [membersFilter, setMembersFilter] = useState<MembersFilter>("all");
  const [currentPage, setCurrentPage] = useState(1);

  // Add team dialog
  const [showAddModal, setShowAddModal] = useState(false);
  const [formName, setFormName] = useState("");
  const [formFocus, setFormFocus] = useState("");
  const [addSubmitted, setAddSubmitted] = useState(false);

  // Invite dialog
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRoleId, setInviteRoleId] = useState("");
  const [inviteSubmitted, setInviteSubmitted] = useState(false);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [inviteResult, setInviteResult] = useState<InviteResult | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);

  // ── Real numbers only ──
  // Distinct people across all teams (one person can be in several teams).
  const peopleInTeams = useMemo(() => {
    const ids = new Set<string>();
    teams.forEach((t) => (t.users || []).forEach((u) => ids.add(u.id)));
    return ids.size;
  }, [teams]);
  const emptyTeams = teams.filter((t) => t.members === 0).length;
  // Teams by size, largest first, for the "Largest team" tile and the size bars.
  const bySize = useMemo(() => [...teams].sort((a, b) => b.members - a.members), [teams]);
  const largest = bySize[0];

  const fetchTeams = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<TeamRow[] | { teams: TeamRow[] }>("/api/teams");
      setTeams(Array.isArray(data) ? data : data.teams || []);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchRoles = useCallback(async () => {
    setRolesError(null);
    try {
      const data = await apiFetch<RoleOption[]>("/api/teams/roles");
      setRoles(Array.isArray(data) ? data : []);
    } catch (err) {
      setRolesError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    fetchTeams();
  }, [fetchTeams]);
  useRefreshHandler(fetchTeams);

  useEffect(() => {
    if (canManage) fetchRoles();
  }, [canManage, fetchRoles]);

  // /dashboard/teams?invite=1 opens the invite dialog (linked from Settings and the command menu).
  useEffect(() => {
    if (authLoading) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("invite") !== "1") return;
    window.history.replaceState({}, "", "/dashboard/teams");
    if (canManage) setShowInviteModal(true);
    else toast.error("Only people who can manage members can invite someone. Ask a workspace admin.");
  }, [authLoading, canManage]);

  // ── Add team ──
  const addNameError = addSubmitted && !formName.trim() ? "Enter a team name." : null;

  const resetAdd = () => {
    setShowAddModal(false);
    setFormName("");
    setFormFocus("");
    setAddSubmitted(false);
  };

  const closeAdd = () => {
    if (!isSubmitting) resetAdd();
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddSubmitted(true);
    if (!formName.trim()) return;
    setIsSubmitting(true);
    try {
      await apiFetch("/api/teams", { method: "POST", json: { name: formName.trim(), focus: formFocus.trim() } });
      toast.success(`Created ${formName.trim()}`);
      setIsSubmitting(false);
      resetAdd();
      fetchTeams();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't create the team. Try again."));
      setIsSubmitting(false);
    }
  };

  // ── Invite ──
  const inviteErrors = {
    name: inviteSubmitted && !inviteName.trim() ? "Enter their name." : null,
    email: inviteSubmitted && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim()) ? "Enter a valid email address." : null,
    role: inviteSubmitted && !inviteRoleId ? "Pick a role." : null,
  };

  const resetInvite = () => {
    setShowInviteModal(false);
    setInviteResult(null);
    setInviteName("");
    setInviteEmail("");
    setInviteRoleId("");
    setSelectedTeamIds([]);
    setInviteSubmitted(false);
  };

  const closeInvite = () => {
    if (isSubmitting) return;
    resetInvite();
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteSubmitted(true);
    if (!inviteName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim()) || !inviteRoleId) return;
    setIsSubmitting(true);
    try {
      const data = await apiFetch<{ emailSent?: boolean; temporaryPassword?: string | null }>("/api/teams/members", {
        method: "POST",
        json: { name: inviteName.trim(), email: inviteEmail.trim(), roleId: inviteRoleId, teamIds: selectedTeamIds },
      });
      const emailSent = Boolean(data.emailSent);
      if (emailSent) toast.success(`Added ${inviteName.trim()}. Invitation email sent.`);
      else toast.warning(`Added ${inviteName.trim()}, but the invitation email could not be sent.`);
      // Always show the result screen so the admin sees whether the email went out.
      setInviteResult({ email: inviteEmail.trim(), emailSent, temporaryPassword: data.temporaryPassword ?? null });
      fetchTeams();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't add this member. Try again."));
    } finally {
      setIsSubmitting(false);
    }
  };

  // ── Export ──
  const handleExportCSV = () => {
    if (teams.length === 0) return;
    // Only real fields. Quote every value so commas in names do not break the columns.
    const quote = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = ["Name", "Members", "Focus", "Created"];
    const csvContent = [
      headers.join(","),
      ...teams.map((t) => [t.name, t.members, t.focus, t.createdAt ? new Date(t.createdAt).toISOString().slice(0, 10) : ""].map(quote).join(",")),
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "noviant_teams_export.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Downloaded the teams CSV");
  };

  const filteredTeams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return teams.filter(
      (t) =>
        (membersFilter === "all" || t.members === 0) &&
        (!q || t.name.toLowerCase().includes(q) || (t.focus || "").toLowerCase().includes(q))
    );
  }, [teams, searchQuery, membersFilter]);

  // A new filter starts from the first page.
  useEffect(() => {
    setCurrentPage(1);
  }, [membersFilter]);

  const paginatedTeams = filteredTeams.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

  // ── Table Columns ─────────────────────────────────────────────────────────
  const columns = useMemo<ColumnDef<TeamRow, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Team",
        cell: ({ row }) => {
          const item = row.original;
          return (
            <Link href={`/dashboard/teams/${item.id}`} className="tm-team-col tm-team-link">
              <TeamTile name={item.name} />
              <span style={{ minWidth: 0 }}>
                <span className="tm-team-title">{item.name}</span>
                <span className="tm-team-desc">
                  {item.members} member{item.members === 1 ? "" : "s"}
                </span>
              </span>
            </Link>
          );
        },
        size: 300,
      },
      {
        accessorKey: "members",
        header: "Members",
        cell: ({ row }) => (
          <div className="tm-members-cell">
            {row.original.users?.length ? <AvatarStack people={row.original.users} max={4} size="sm" /> : <span className="tm-text-muted">No members yet</span>}
            {row.original.users?.length ? <span className="tm-num">{row.original.members}</span> : null}
          </div>
        ),
        size: 180,
      },
      {
        accessorKey: "focus",
        header: "Key focus",
        cell: ({ row }) => (row.original.focus ? <StatusBadge tone="neutral">{row.original.focus}</StatusBadge> : <span className="tm-text-muted">Not set</span>),
        size: 160,
      },
      {
        accessorKey: "createdAt",
        header: "Created",
        cell: ({ row }) => (
          <div className="tm-text-muted">{row.original.createdAt ? new Date(row.original.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—"}</div>
        ),
        size: 140,
      },
      {
        id: "open",
        header: () => <span className="sr-only">Open</span>,
        cell: ({ row }) => (
          <div className="tm-row-actions">
            <Link
              href={`/dashboard/teams/${row.original.id}`}
              className="ui-icon-btn ui-icon-btn--sm tm-ghost-icon"
              aria-label={`Open ${row.original.name}`}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          </div>
        ),
        size: 60,
      },
    ],
    []
  );

  const renderBody = () => {
    if (loading) {
      return viewMode === "list" ? (
        <div className="tm-skel-list" aria-busy="true">
          <span className="sr-only">Loading teams…</span>
          {Array.from({ length: 6 }).map((_, i) => (
            <div className="tm-skel-row" key={`skel-${i}`}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flex: 2 }}>
                <Skel w={36} h={36} r={8} />
                <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                  <Skel w="60%" h={14} />
                  <Skel w="40%" h={12} />
                </div>
              </div>
              <div style={{ flex: 1 }}><Skel w={88} h={12} /></div>
              <div style={{ flex: 1 }}><Skel w={64} h={12} /></div>
            </div>
          ))}
        </div>
      ) : (
        <div className="tm-card-grid" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skel key={`skel-g-${i}`} h={140} r={16} />
          ))}
        </div>
      );
    }

    if (loadError) {
      return <ErrorState title="Couldn't load teams" message={loadError} onRetry={fetchTeams} />;
    }

    if (teams.length === 0) {
      return (
        <div className="ui-card">
          <EmptyState
            icon={<Users />}
            title="No teams yet"
            description={canManage ? "Create a team to group people who work together." : "An admin hasn't created any teams yet."}
            action={
              canManage ? (
                <button type="button" className="ui-btn ui-btn--primary" onClick={() => setShowAddModal(true)}>
                  <Plus size={16} aria-hidden="true" /> Add team
                </button>
              ) : undefined
            }
          />
        </div>
      );
    }

    if (filteredTeams.length === 0) {
      return (
        <div className="ui-card">
          {membersFilter === "none" && !searchQuery.trim() ? (
            <EmptyState compact icon={<Users />} title="Every team has members" description="No team is empty right now." />
          ) : (
            <EmptyState compact icon={<Users />} title="No teams match" description="Try a different name, focus or members filter." />
          )}
        </div>
      );
    }

    return (
      <>
        {compact ? (
          <ul className="ui-list-group__card tm-mlist" aria-label="Teams">
            {paginatedTeams.map((row) => (
              <li key={row.id}>
                <Link href={`/dashboard/teams/${row.id}`} className="ui-list-row ui-list-row--action press">
                  <TeamTile name={row.name} />
                  <span className="ui-list-row__main">
                    <span className="ui-list-row__text">
                      <span className="ui-list-row__label">{row.name}</span>
                      <span className="ui-list-row__hint">
                        {row.members} member{row.members === 1 ? "" : "s"}
                        {row.focus ? ` · ${row.focus}` : ""}
                      </span>
                    </span>
                    <ChevronRight className="ui-list-row__chevron" size={18} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : viewMode === "list" ? (
          <DataTable columns={columns} data={paginatedTeams} />
        ) : (
          <ul className="tm-card-grid">
            {paginatedTeams.map((row) => (
              <li key={row.id}>
                <Link href={`/dashboard/teams/${row.id}`} className="tm-team-card fx-spotlight fx-spotlight--border" onPointerMove={trackSpotlight}>
                  <span className="tm-team-card__head">
                    <TeamTile name={row.name} size="lg" />
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span className="type-heading tm-block">{row.name}</span>
                      <span className="tm-team-desc">
                        {row.members} member{row.members === 1 ? "" : "s"}
                      </span>
                    </span>
                    <ChevronRight size={16} className="tm-team-card__go" aria-hidden="true" />
                  </span>
                  <span className="tm-team-card__foot">
                    {row.users?.length ? <AvatarStack people={row.users} max={5} /> : <span className="tm-text-muted">No members yet</span>}
                    {row.focus && <StatusBadge tone="neutral">{row.focus}</StatusBadge>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="tm-pagination-wrap">
          <Pagination page={currentPage} pageSize={ITEMS_PER_PAGE} total={filteredTeams.length} onPageChange={setCurrentPage} noun="teams" />
        </div>
      </>
    );
  };

  return (
    <main className="db-content tm-page">
      {/* ── Header ── */}
      <PageHeader
        title="Teams"
        subtitle="See your teams and who is in them."
        actions={compact ? (
          canManage && (
            <button type="button" className="ui-btn ui-btn--primary" onClick={() => setShowAddModal(true)}>
              <Plus size={16} aria-hidden="true" />
              Add team
            </button>
          )
        ) : (
          <>
            {canManage ? (
              /* The less-used actions sit behind "…", so the header keeps one secondary and one primary button. */
              <MoreMenu
                label="More team actions"
                items={[
                  { label: "Members and roles", icon: <Shield aria-hidden="true" />, href: "/dashboard/settings/members" },
                  { label: "Export CSV", icon: <Download aria-hidden="true" />, disabled: teams.length === 0, onSelect: handleExportCSV },
                ]}
              />
            ) : (
              <button type="button" className="ui-btn ui-btn--secondary" onClick={handleExportCSV} disabled={teams.length === 0}>
                <Download size={16} aria-hidden="true" />
                Export CSV
              </button>
            )}
            {canManage && (
              <>
                <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setShowInviteModal(true)}>
                  <UserPlus size={16} aria-hidden="true" />
                  Invite member
                </button>
                <button type="button" className="ui-btn ui-btn--primary" onClick={() => setShowAddModal(true)}>
                  <Plus size={16} aria-hidden="true" />
                  Add team
                </button>
              </>
            )}
          </>
        )}
      />

      {/* Phones: the secondary header actions live in an action sheet behind the top bar's ⋯. */}
      {compact && (
        <>
          <TopBarActions>
            <MoreButton label="Team actions" onClick={() => setSheetOpen(true)} />
          </TopBarActions>
          <ActionSheet
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            title="Teams"
            actions={[
              { label: "Invite member", icon: UserPlus, tone: "accent", hidden: !canManage, onSelect: () => setShowInviteModal(true) },
              { label: "Members and roles", icon: Shield, tone: "blue", hidden: !canManage, onSelect: () => router.push("/dashboard/settings/members") },
              {
                label: "Export CSV",
                hint: teams.length === 0 ? "No teams to export yet" : "Name, members, focus and created date",
                icon: Download,
                tone: "slate",
                onSelect: () => (teams.length === 0 ? toast.info("There are no teams to export yet.") : handleExportCSV()),
              },
            ]}
          />
        </>
      )}

      <UrlParamSync name="members" value={membersFilter} onChange={setMembersFilter} values={MEMBERS_FILTERS} defaultValue="all" />

      {/* ── Stat Cards ── */}
      {!loadError && (
        <div className="tm-stats-grid">
          <StatTile icon={<Users />} value={teams.length} loading={loading} label="Teams" note="In this workspace" href="/dashboard/teams" />
          {/* People are listed in Settings → Members, which only people who manage members can open. */}
          <StatTile
            icon={<UserPlus />}
            well="neutral"
            value={peopleInTeams}
            loading={loading}
            label="People in teams"
            note="Counted once"
            href={canManage ? "/dashboard/settings/members" : undefined}
          />
          <StatTile
            icon={<UserX />}
            well={emptyTeams > 0 ? "warning" : "neutral"}
            value={emptyTeams}
            loading={loading}
            label="Empty teams"
            note={emptyTeams > 0 ? "Add people" : "All staffed"}
            noteTone={emptyTeams > 0 ? "warning" : "neutral"}
            href="/dashboard/teams?members=none"
          />
          <StatTile
            icon={<Crown />}
            well="neutral"
            value={largest?.members ?? 0}
            loading={loading}
            label="Largest team"
            note={largest ? largest.name : "No teams yet"}
            href={largest ? `/dashboard/teams/${largest.id}` : undefined}
          />
        </div>
      )}

      {/* ── Controls Row ── */}
      {!loadError && teams.length > 0 && (
        <FilterToolbar
          search={{
            value: searchQuery,
            onChange: (v) => {
              setSearchQuery(v);
              setCurrentPage(1);
            },
            placeholder: "Search teams",
          }}
          filters={[
            {
              id: "members",
              label: "Members",
              options: [{ value: "none", label: "No members" }],
              value: membersFilter,
              onChange: (v) => setMembersFilter(v === "none" ? "none" : "all"),
              emptyValue: "all",
            },
          ]}
          actions={compact ? undefined : (
            <SegmentedControl
              label="View"
              size="sm"
              value={viewMode}
              onChange={setViewMode}
              segments={[
                { value: "list", label: <span className="sr-only">List view</span>, icon: <List size={16} aria-hidden="true" /> },
                { value: "grid", label: <span className="sr-only">Grid view</span>, icon: <Grid size={16} aria-hidden="true" /> },
              ]}
            />
          )}
        />
      )}

      {/* ── Main Layout ── */}
      <div className="tm-main-grid">
        <div className={`tm-table-container ${viewMode === "grid" || compact ? "is-grid" : ""}`}>{renderBody()}</div>

        <div className="tm-sidebar">
          <div className="ui-card tm-panel">
            <section className="tm-panel__section" aria-labelledby="tm-size-title">
              <div className="tm-panel__head">
                <h2 id="tm-size-title" className="tm-panel__heading">Team size</h2>
                <span className="type-caption">Members</span>
              </div>
              {bySize.length === 0 ? (
                <p className="type-caption">No teams yet.</p>
              ) : (
                <ul className="tm-size-bars">
                  {bySize.slice(0, 6).map((t) => (
                    <li key={t.id}>
                      <Link href={`/dashboard/teams/${t.id}`} className="tm-size-bar">
                        <span className="tm-size-bar__line">
                          <span>{t.name}</span>
                          <b className="tabular">{t.members}</b>
                        </span>
                        <span className="tm-size-bar__track" aria-hidden="true">
                          <span style={{ width: `${(t.members / Math.max(1, largest?.members ?? 1)) * 100}%` }} />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="tm-panel__section" aria-labelledby="tm-metrics-title">
              <div className="tm-panel__head">
                <h2 id="tm-metrics-title" className="tm-panel__heading">Team metrics</h2>
                <span className="ui-badge ui-badge--neutral">Not measured yet</span>
              </div>
              <p className="type-caption tm-panel__text">
                Health, knowledge coverage and activity scores aren&apos;t measured yet, so they aren&apos;t shown. Member counts come
                from the people assigned to each team.
              </p>
            </section>
          </div>
        </div>
      </div>

      {/* ── Add Team Dialog ── */}
      <Dialog
        open={showAddModal}
        onClose={closeAdd}
        dismissible={!isSubmitting}
        title="Add team"
        description="You can add members from the team's page after it's created."
        size="sm"
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={closeAdd} disabled={isSubmitting}>
              Cancel
            </button>
            <button type="submit" form="add-team-form" className="ui-btn ui-btn--primary" disabled={isSubmitting}>
              {isSubmitting ? "Creating…" : "Create team"}
            </button>
          </>
        }
      >
        <form id="add-team-form" onSubmit={handleAddSubmit} className="tm-form" noValidate>
          <div>
            <label htmlFor="team-name" className="tm-field-label">Team name</label>
            <input
              id="team-name"
              type="text"
              className="ui-input"
              placeholder="e.g. Design Operations"
              value={formName}
              maxLength={100}
              onChange={(e) => setFormName(e.target.value)}
              aria-invalid={addNameError ? true : undefined}
              aria-describedby={addNameError ? "team-name-error" : undefined}
            />
            {addNameError && <p id="team-name-error" className="tm-field-error" role="alert">{addNameError}</p>}
          </div>
          <div>
            <label htmlFor="team-focus" className="tm-field-label">
              Key focus <span className="tm-field-hint">(optional)</span>
            </label>
            <input
              id="team-focus"
              type="text"
              className="ui-input"
              placeholder="e.g. User Research"
              value={formFocus}
              maxLength={100}
              onChange={(e) => setFormFocus(e.target.value)}
            />
          </div>
        </form>
      </Dialog>

      {/* ── Invite Member Dialog ── */}
      <Dialog
        open={showInviteModal}
        onClose={inviteResult ? resetInvite : closeInvite}
        dismissible={!isSubmitting}
        title={inviteResult ? "Member added" : "Invite member"}
        description={inviteResult ? undefined : "Creates their account now and emails them a temporary password."}
        footer={
          inviteResult ? (
            <button type="button" className="ui-btn ui-btn--primary" onClick={resetInvite}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="ui-btn ui-btn--secondary" onClick={closeInvite} disabled={isSubmitting}>
                Cancel
              </button>
              <button type="submit" form="invite-form" className="ui-btn ui-btn--primary" disabled={isSubmitting}>
                {isSubmitting ? "Adding…" : "Add and send invite"}
              </button>
            </>
          )
        }
      >
        {inviteResult ? (
          <div className="tm-invite-done">
            {inviteResult.emailSent ? (
              <span className="ui-icon-well ui-icon-well--success"><CheckCircle2 /></span>
            ) : (
              <span className="ui-icon-well"><AlertTriangle /></span>
            )}
            {inviteResult.emailSent ? (
              <p className="type-body tm-muted">Invitation email sent to {inviteResult.email}.</p>
            ) : (
              <p className="type-body tm-muted">
                The invitation email to {inviteResult.email} could not be sent. Share the sign-in details below with them yourself.
              </p>
            )}
            {inviteResult.temporaryPassword && (
              <>
                <div className="tm-password-row">
                  <code className="tm-password">{inviteResult.temporaryPassword}</code>
                  <button
                    type="button"
                    className="ui-icon-btn ui-icon-btn--sm"
                    aria-label="Copy temporary password"
                    onClick={() => {
                      navigator.clipboard
                        .writeText(inviteResult.temporaryPassword || "")
                        .then(() => toast.success("Copied the temporary password"))
                        .catch(() => toast.error("Couldn't copy. Select the password and copy it yourself."));
                    }}
                  >
                    <Copy size={16} aria-hidden="true" />
                  </button>
                </div>
                <p className="type-caption tm-muted tm-hint-row">
                  <Info size={14} aria-hidden="true" />
                  {inviteResult.emailSent
                    ? "Temporary password, shown only in development. It is shown once and cannot be seen again."
                    : "Temporary password. It is shown once and cannot be seen again. Copy it now and ask them to change it after signing in."}
                </p>
              </>
            )}
          </div>
        ) : (
          <form id="invite-form" onSubmit={handleInviteSubmit} className="tm-form" noValidate>
            <div>
              <label htmlFor="invite-name" className="tm-field-label">Name</label>
              <input
                id="invite-name"
                type="text"
                className="ui-input"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="e.g. Jane Doe"
                aria-invalid={inviteErrors.name ? true : undefined}
                aria-describedby={inviteErrors.name ? "invite-name-error" : undefined}
              />
              {inviteErrors.name && <p id="invite-name-error" className="tm-field-error" role="alert">{inviteErrors.name}</p>}
            </div>
            <div>
              <label htmlFor="invite-email" className="tm-field-label">Email</label>
              <input
                id="invite-email"
                type="email"
                className="ui-input"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="jane@example.com"
                autoComplete="off"
                aria-invalid={inviteErrors.email ? true : undefined}
                aria-describedby={inviteErrors.email ? "invite-email-error" : undefined}
              />
              {inviteErrors.email && <p id="invite-email-error" className="tm-field-error" role="alert">{inviteErrors.email}</p>}
            </div>
            <div>
              <span className="tm-field-label" id="invite-role-label">Role</span>
              {rolesError ? (
                <ErrorState compact title="Couldn't load roles" message={rolesError} onRetry={fetchRoles} />
              ) : (
                <Select
                  aria-label="Role"
                  value={inviteRoleId}
                  onChange={setInviteRoleId}
                  placeholder="Select a role"
                  required
                  options={roles.map((r) => ({ value: String(r.id), label: r.name }))}
                />
              )}
              {inviteErrors.role && <p className="tm-field-error" role="alert">{inviteErrors.role}</p>}
            </div>
            {teams.length > 0 && (
              <fieldset className="tm-fieldset">
                <legend className="tm-field-label">
                  Add to teams <span className="tm-field-hint">(optional)</span>
                </legend>
                <div className="tm-chips">
                  {teams.map((t) => {
                    const isSelected = selectedTeamIds.includes(t.id);
                    return (
                      <button
                        type="button"
                        key={t.id}
                        className={`tm-chip ${isSelected ? "is-selected" : ""}`}
                        aria-pressed={isSelected}
                        onClick={() =>
                          setSelectedTeamIds((prev) => (isSelected ? prev.filter((id) => id !== t.id) : [...prev, t.id]))
                        }
                      >
                        {t.name}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}
          </form>
        )}
      </Dialog>
    </main>
  );
}

"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Pencil, Plus, Shield, Trash2 } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact } from "@/lib/mobile";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { useConfirm } from "@/components/ui/confirm";
import { FieldError, PermissionChecklist, permissionLabel, sortPermissions } from "./shared";
import { ROLE_PRESETS, type RolePreset } from "./permission-options";

export interface WorkspaceRole {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
}

/**
 * Lists every workspace role and what it allows. People who can manage members can create roles,
 * edit a role's name and permissions, and delete a role nobody holds (ENT-09).
 */
export default function RolesPanel({
  roles,
  error,
  onRetry,
  memberCounts,
  canManage,
  onCreated,
  onUpdated,
  onDeleted,
}: {
  roles: WorkspaceRole[];
  error: string | null;
  onRetry: () => void;
  /** People per role id. Only known to people who can see the member list. */
  memberCounts: Record<string, number> | null;
  canManage: boolean;
  onCreated: (role: WorkspaceRole) => void;
  onUpdated?: (role: WorkspaceRole) => void;
  onDeleted?: (id: string) => void;
}) {
  const compact = useIsCompact();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  // The role being edited; null while creating.
  const [editing, setEditing] = useState<WorkspaceRole | null>(null);
  // Phones: the role whose permissions are shown in a sheet.
  const [viewing, setViewing] = useState<WorkspaceRole | null>(null);
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);

  const trimmed = name.trim();
  const nameError = !submitted
    ? null
    : !trimmed
      ? "Enter a role name."
      : roles.some((r) => r.id !== editing?.id && r.name.toLowerCase() === trimmed.toLowerCase())
        ? "A role with this name already exists."
        : null;
  const permsError = submitted && permissions.length === 0 ? "Pick at least one permission." : null;

  // Which preset filled the form, so picking another one can replace its name.
  const [preset, setPreset] = useState<string | null>(null);

  const applyPreset = (p: RolePreset, taken: boolean) => {
    // A role with that name exists already: keep the permissions and let them name this one.
    const fromPreset = ROLE_PRESETS.some((x) => name === x.name);
    if (!name.trim() || fromPreset) setName(taken ? "" : p.name);
    setPermissions(p.permissions);
    setPreset(p.name);
  };

  const close = () => {
    if (saving) return;
    setOpen(false);
    setEditing(null);
    setName("");
    setPermissions([]);
    setSubmitted(false);
    setPreset(null);
  };

  const startEdit = (role: WorkspaceRole) => {
    setViewing(null);
    setEditing(role);
    setName(role.name);
    setPermissions(role.permissions);
    setSubmitted(false);
    setOpen(true);
  };

  const remove = async (role: WorkspaceRole) => {
    const ok = await confirm({
      title: `Delete the ${role.name} role?`,
      description: "Only roles nobody holds can be deleted. This can't be undone.",
      confirmLabel: "Delete role",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/teams/roles/${role.id}`, { method: "DELETE" });
      setViewing(null);
      onDeleted?.(role.id);
      toast.success(`Deleted the ${role.name} role`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't delete the role."));
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!trimmed || permissions.length === 0 || roles.some((r) => r.id !== editing?.id && r.name.toLowerCase() === trimmed.toLowerCase())) return;
    setSaving(true);
    if (editing) {
      try {
        const role = await apiFetch<WorkspaceRole>(`/api/teams/roles/${editing.id}`, { method: "PATCH", json: { name: trimmed, permissions } });
        onUpdated?.({ ...editing, ...role, permissions: Array.isArray(role.permissions) ? role.permissions : permissions });
        toast.success(`Saved the ${trimmed} role`);
        setSaving(false);
        close();
      } catch (err) {
        toast.error(errorMessage(err, "Couldn't save the role. Try again."));
        setSaving(false);
      }
      return;
    }
    try {
      const role = await apiFetch<WorkspaceRole>("/api/teams/roles", {
        method: "POST",
        json: { name: trimmed, permissions },
      });
      onCreated({ ...role, permissions: Array.isArray(role.permissions) ? role.permissions : permissions });
      toast.success(`Created the ${trimmed} role`);
      setSaving(false);
      setOpen(false);
      setName("");
      setPermissions([]);
      setSubmitted(false);
      setPreset(null);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't create the role. Try again."));
      setSaving(false);
    }
  };

  const createDialog = (
    <Dialog
      open={open}
      onClose={close}
      dismissible={!saving}
      title={editing ? `Edit ${editing.name}` : "Create role"}
      description={editing ? "Changes apply to everyone with this role straight away." : "Pick what people with this role can do. You can assign it from the member list."}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={close} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="create-role-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving ? "Saving…" : editing ? "Save role" : "Create role"}
          </button>
        </>
      }
    >
      <form id="create-role-form" className="settings-form" onSubmit={submit} noValidate>
        {!editing && (
          <div className="settings-field">
            <span className="settings-row-label" id="role-presets-label">Start from</span>
            <div className="role-presets" role="group" aria-labelledby="role-presets-label">
              {ROLE_PRESETS.map((p) => {
                const taken = roles.some((r) => r.name.toLowerCase() === p.name.toLowerCase());
                return (
                  <button
                    key={p.name}
                    type="button"
                    className="role-preset"
                    data-active={preset === p.name || undefined}
                    aria-pressed={preset === p.name}
                    onClick={() => applyPreset(p, taken)}
                  >
                    <span className="role-preset__name">{p.name}</span>
                    <span className="role-preset__desc">{p.description}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="settings-field">
          <label htmlFor="role-name" className="settings-row-label">Role name</label>
          <input
            id="role-name"
            type="text"
            className="ui-input"
            placeholder="e.g. Editor"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? "role-name-error" : undefined}
          />
          <FieldError id="role-name-error" message={nameError} />
        </div>
        <fieldset className="settings-fieldset" aria-describedby={permsError ? "role-perms-error" : undefined}>
          <legend className="settings-row-label">Permissions</legend>
          <PermissionChecklist value={permissions} onChange={setPermissions} />
          <FieldError id="role-perms-error" message={permsError} />
        </fieldset>
      </form>
    </Dialog>
  );

  const countText = (id: string) => {
    const count = memberCounts?.[id];
    return count === undefined ? undefined : `${count} ${count === 1 ? "person" : "people"}`;
  };

  // ── Phones: roles as rows; tap one to see what it allows ──
  if (compact) {
    return (
      <>
        {error ? (
          <ErrorState compact title="Couldn't load roles" message={error} onRetry={onRetry} />
        ) : (
          <ListGroup title="Roles and permissions" footer={canManage ? "Tap a role to see, edit or delete it. Only roles nobody holds can be deleted." : undefined}>
            {roles.map((role) => (
              <ListRow
                key={role.id}
                icon={Shield}
                tone="slate"
                label={role.name}
                hint={role.description || `${role.permissions.length} permission${role.permissions.length === 1 ? "" : "s"}`}
                value={countText(role.id)}
                onClick={() => setViewing(role)}
              />
            ))}
            {canManage && (
              <ListRow icon={Plus} tone="accent" label="Create role" chevron={false} onClick={() => setOpen(true)} />
            )}
          </ListGroup>
        )}

        <Dialog
          open={viewing !== null}
          onClose={() => setViewing(null)}
          size="sm"
          title={viewing?.name ?? "Role"}
          description={[viewing?.description, viewing ? countText(viewing.id) : undefined].filter(Boolean).join(" · ") || undefined}
        >
          {viewing && (
            <>
              <h3 className="ui-list-group__title settings-sheet-title">What this role can do</h3>
              <div className="ui-list-group__card settings-sheet-list">
                {viewing.permissions.length === 0 ? (
                  <ListRow label="No permissions" />
                ) : (
                  sortPermissions(viewing.permissions).map((p) => (
                    <ListRow key={p} icon={Check} tone="green" label={permissionLabel(p)} />
                  ))
                )}
              </div>
              {canManage && (
                <div className="ui-list-group__card settings-sheet-list" style={{ marginTop: 12 }}>
                  <ListRow icon={Pencil} tone="blue" label="Edit role" onClick={() => startEdit(viewing)} />
                  <ListRow icon={Trash2} tone="red" label="Delete role" destructive chevron={false} onClick={() => remove(viewing)} />
                </div>
              )}
            </>
          )}
        </Dialog>

        {createDialog}
      </>
    );
  }

  return (
    <section className="ui-card settings-card" aria-labelledby="roles-heading">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h3 id="roles-heading" className="type-heading">Roles and permissions</h3>
          <p className="type-caption">What each role can do. Only roles nobody holds can be deleted.</p>
        </div>
        {canManage && (
          <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setOpen(true)}>
            <Plus size={16} aria-hidden="true" /> Create role
          </button>
        )}
      </div>

      {error ? (
        <div className="settings-card-body">
          <ErrorState compact title="Couldn't load roles" message={error} onRetry={onRetry} />
        </div>
      ) : (
        <ul className="settings-role-list">
          {roles.map((role) => {
            const count = memberCounts?.[role.id];
            return (
              <li key={role.id} className="settings-role">
                <div className="settings-role__head">
                  <span className="settings-row-icon" aria-hidden="true"><Shield size={16} /></span>
                  <div className="settings-role__titles">
                    <p className="settings-row-label">
                      {role.name}
                      {count !== undefined && (
                        <span className="settings-role__count"> · {count} {count === 1 ? "person" : "people"}</span>
                      )}
                    </p>
                    {role.description && <p className="settings-row-desc">{role.description}</p>}
                  </div>
                  {canManage && (
                    <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                      <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => startEdit(role)}>
                        <Pencil size={14} aria-hidden="true" /> Edit<span className="sr-only"> {role.name}</span>
                      </button>
                      {count === 0 && (
                        <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost" onClick={() => remove(role)}>
                          <Trash2 size={14} aria-hidden="true" /> Delete<span className="sr-only"> {role.name}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <ul className="settings-perm-list" aria-label={`${role.name} permissions`}>
                  {role.permissions.length === 0 ? (
                    <li className="type-caption">No permissions</li>
                  ) : (
                    sortPermissions(role.permissions).map((p) => (
                      <li key={p} className="ui-badge ui-badge--neutral">{permissionLabel(p)}</li>
                    ))
                  )}
                </ul>
              </li>
            );
          })}
        </ul>
      )}

      {createDialog}
    </section>
  );
}

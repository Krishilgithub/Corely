"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Shield } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { FieldError, PERMISSION_OPTIONS, permissionLabel } from "./shared";

export interface WorkspaceRole {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
}

/**
 * Lists every workspace role and what it allows. Roles can be created here,
 * but not edited or deleted: there is no API for that yet, so the list is
 * read-only apart from "Create role".
 */
export default function RolesPanel({
  roles,
  error,
  onRetry,
  memberCounts,
  canManage,
  onCreated,
}: {
  roles: WorkspaceRole[];
  error: string | null;
  onRetry: () => void;
  /** People per role id. Only known to people who can see the member list. */
  memberCounts: Record<string, number> | null;
  canManage: boolean;
  onCreated: (role: WorkspaceRole) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);

  const trimmed = name.trim();
  const nameError = !submitted
    ? null
    : !trimmed
      ? "Enter a role name."
      : roles.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())
        ? "A role with this name already exists."
        : null;
  const permsError = submitted && permissions.length === 0 ? "Pick at least one permission." : null;

  const close = () => {
    if (saving) return;
    setOpen(false);
    setName("");
    setPermissions([]);
    setSubmitted(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!trimmed || permissions.length === 0 || roles.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())) return;
    setSaving(true);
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
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't create the role. Try again."));
      setSaving(false);
    }
  };

  return (
    <section className="ui-card settings-card" aria-labelledby="roles-heading">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h3 id="roles-heading" className="type-heading">Roles and permissions</h3>
          <p className="type-caption">What each role can do. Roles can&apos;t be edited or deleted yet.</p>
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
                </div>
                <ul className="settings-perm-list" aria-label={`${role.name} permissions`}>
                  {role.permissions.length === 0 ? (
                    <li className="type-caption">No permissions</li>
                  ) : (
                    role.permissions.map((p) => (
                      <li key={p} className="ui-badge ui-badge--neutral">{permissionLabel(p)}</li>
                    ))
                  )}
                </ul>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={open}
        onClose={close}
        dismissible={!saving}
        title="Create role"
        description="Pick what people with this role can do. You can assign it from the member list."
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={close} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="create-role-form" className="ui-btn ui-btn--primary" disabled={saving}>
              {saving ? "Creating…" : "Create role"}
            </button>
          </>
        }
      >
        <form id="create-role-form" className="settings-form" onSubmit={submit} noValidate>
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
            <div className="settings-checkbox-list">
              {PERMISSION_OPTIONS.map((perm) => (
                <label key={perm.value} className="settings-checkbox">
                  <input
                    type="checkbox"
                    checked={permissions.includes(perm.value)}
                    onChange={(e) =>
                      setPermissions((prev) =>
                        e.target.checked ? [...prev, perm.value] : prev.filter((p) => p !== perm.value)
                      )
                    }
                  />
                  <span>{perm.label}</span>
                </label>
              ))}
            </div>
            <FieldError id="role-perms-error" message={permsError} />
          </fieldset>
        </form>
      </Dialog>
    </section>
  );
}

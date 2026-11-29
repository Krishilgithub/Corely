"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Plus, Shield } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact } from "@/lib/mobile";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { ListGroup, ListRow } from "@/components/ui/list-group";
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
  const compact = useIsCompact();
  const [open, setOpen] = useState(false);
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

  const createDialog = (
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
          <ListGroup title="Roles and permissions" footer="Roles can't be edited or deleted yet.">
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
                  viewing.permissions.map((p) => (
                    <ListRow key={p} icon={Check} tone="green" label={permissionLabel(p)} />
                  ))
                )}
              </div>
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

      {createDialog}
    </section>
  );
}

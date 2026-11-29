"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Copy, Info } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { FieldError } from "./shared";
import type { WorkspaceRole } from "./RolesPanel";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface TeamOption {
  id: string;
  name: string;
}

interface InviteResult {
  email: string;
  emailSent: boolean;
  temporaryPassword: string | null;
}

/**
 * "Invite member": creates the person's account (POST /api/teams/members, the same call the
 * Teams page uses) and emails them a temporary password. Opens from the Members tab's button
 * and from /dashboard/settings/members?invite=1 (the phone's Create sheet).
 */
export default function InviteMemberDialog({
  open,
  onClose,
  roles,
  onInvited,
}: {
  open: boolean;
  onClose: () => void;
  roles: WorkspaceRole[];
  onInvited: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<InviteResult | null>(null);

  // Teams are optional; load them when the dialog opens. A failure just hides the picker.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiFetch<TeamOption[] | { teams: TeamOption[] }>("/api/teams")
      .then((data) => {
        if (!cancelled) setTeams(Array.isArray(data) ? data : data.teams || []);
      })
      .catch(() => {
        if (!cancelled) setTeams([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const errors = {
    name: submitted && !name.trim() ? "Enter their name." : null,
    email: submitted && !EMAIL_RE.test(email.trim()) ? "Enter a valid email address." : null,
    role: submitted && !roleId ? "Pick a role." : null,
  };

  const reset = () => {
    setName("");
    setEmail("");
    setRoleId("");
    setTeamIds([]);
    setSubmitted(false);
    setResult(null);
    onClose();
  };

  const close = () => {
    if (!saving) reset();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!name.trim() || !EMAIL_RE.test(email.trim()) || !roleId) return;
    setSaving(true);
    try {
      const data = await apiFetch<{ emailSent?: boolean; temporaryPassword?: string | null }>("/api/teams/members", {
        method: "POST",
        json: { name: name.trim(), email: email.trim(), roleId, teamIds },
      });
      const emailSent = Boolean(data.emailSent);
      if (emailSent) toast.success(`Added ${name.trim()}. Invitation email sent.`);
      else toast.warning(`Added ${name.trim()}, but the invitation email could not be sent.`);
      // Always show the result so the admin sees whether the email went out.
      setResult({ email: email.trim(), emailSent, temporaryPassword: data.temporaryPassword ?? null });
      onInvited();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't add this member. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={result ? reset : close}
      dismissible={!saving}
      title={result ? "Member added" : "Invite member"}
      description={result ? undefined : "Creates their account now and emails them a temporary password."}
      footer={
        result ? (
          <button type="button" className="ui-btn ui-btn--primary" onClick={reset}>
            Done
          </button>
        ) : (
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={close} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="settings-invite-form" className="ui-btn ui-btn--primary" disabled={saving}>
              {saving ? "Adding…" : "Add and send invite"}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="settings-invite-done">
          {result.emailSent ? (
            <span className="ui-icon-well ui-icon-well--success"><CheckCircle2 /></span>
          ) : (
            <span className="ui-icon-well"><AlertTriangle /></span>
          )}
          <p className="type-body settings-text">
            {result.emailSent
              ? `Invitation email sent to ${result.email}.`
              : `The invitation email to ${result.email} could not be sent. Share the sign-in details below with them yourself.`}
          </p>
          {result.temporaryPassword && (
            <>
              <div className="settings-password-row">
                <code className="settings-key-chip settings-password">{result.temporaryPassword}</code>
                <button
                  type="button"
                  className="ui-icon-btn ui-icon-btn--sm"
                  aria-label="Copy temporary password"
                  onClick={() => {
                    navigator.clipboard
                      .writeText(result.temporaryPassword || "")
                      .then(() => toast.success("Copied the temporary password"))
                      .catch(() => toast.error("Couldn't copy. Select the password and copy it yourself."));
                  }}
                >
                  <Copy size={16} aria-hidden="true" />
                </button>
              </div>
              <p className="settings-readonly-note">
                <Info size={14} aria-hidden="true" />
                <span>
                  {result.emailSent
                    ? "Temporary password, shown only in development. It is shown once and cannot be seen again."
                    : "Temporary password. It is shown once and cannot be seen again. Copy it now and ask them to change it after signing in."}
                </span>
              </p>
            </>
          )}
        </div>
      ) : (
        <form id="settings-invite-form" className="settings-form" onSubmit={submit} noValidate>
          <div className="settings-field">
            <label htmlFor="settings-invite-name" className="settings-row-label">Name</label>
            <input
              id="settings-invite-name"
              type="text"
              className="ui-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Jane Doe"
              autoComplete="off"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "settings-invite-name-error" : undefined}
            />
            <FieldError id="settings-invite-name-error" message={errors.name} />
          </div>
          <div className="settings-field">
            <label htmlFor="settings-invite-email" className="settings-row-label">Email</label>
            <input
              id="settings-invite-email"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              className="ui-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jane@example.com"
              autoComplete="off"
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? "settings-invite-email-error" : undefined}
            />
            <FieldError id="settings-invite-email-error" message={errors.email} />
          </div>
          <div className="settings-field">
            <span className="settings-row-label" id="settings-invite-role-label">Role</span>
            <Select
              aria-label="Role"
              value={roleId}
              onChange={setRoleId}
              placeholder="Select a role"
              required
              options={roles.map((r) => ({ value: r.id, label: r.name }))}
            />
            <FieldError id="settings-invite-role-error" message={errors.role} />
          </div>
          {teams.length > 0 && (
            <fieldset className="settings-fieldset">
              <legend className="settings-row-label">
                Add to teams <span className="settings-role__count">(optional)</span>
              </legend>
              <div className="settings-chips">
                {teams.map((t) => {
                  const selected = teamIds.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`settings-chip press${selected ? " is-selected" : ""}`}
                      aria-pressed={selected}
                      onClick={() => setTeamIds((prev) => (selected ? prev.filter((id) => id !== t.id) : [...prev, t.id]))}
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
  );
}

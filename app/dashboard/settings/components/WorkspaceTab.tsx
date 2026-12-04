"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Building2 } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { ErrorState } from "@/components/ui/feedback";
import { useAuth } from "@/app/lib/auth-context";
import {
  FieldError,
  MANAGE_MEMBERS,
  NotAvailableCard,
  ReadOnlyNote,
  SettingsSectionHead,
  SettingsSkeleton,
} from "./shared";
import BotsSection from "./BotsSection";

interface SettingsPayload {
  workspace: { id: string; name: string; slug: string; plan: string };
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function validateName(name: string): string | null {
  if (!name.trim()) return "Enter a workspace name.";
  if (name.trim().length > 100) return "Keep the workspace name under 100 characters.";
  return null;
}

function validateSlug(slug: string): string | null {
  const s = slug.trim();
  if (s.length < 2) return "The slug needs at least 2 characters.";
  if (s.length > 48) return "Keep the slug under 48 characters.";
  if (!SLUG_RE.test(s)) return "Use lowercase letters, numbers and single hyphens only.";
  return null;
}

export default function WorkspaceTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_MEMBERS);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ name: string; slug: string; plan: string } | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<SettingsPayload>("/api/settings");
      const ws = { name: data.workspace.name || "", slug: data.workspace.slug || "", plan: data.workspace.plan || "" };
      setSaved(ws);
      setName(ws.name);
      setSlug(ws.slug);
      setTouched(false);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const nameChanged = saved !== null && name.trim() !== saved.name;
  const slugChanged = saved !== null && slug.trim() !== saved.slug;
  const nameError = touched || nameChanged ? validateName(name) : null;
  // Only check the slug when it is being changed: older slugs may not follow today's rule.
  const slugError = slugChanged ? validateSlug(slug) : null;

  // Pull to refresh (phones). Unsaved edits are kept: refresh only when nothing has changed.
  useRefreshHandler(() => (nameChanged || slugChanged ? undefined : load()));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (validateName(name) || (slugChanged && validateSlug(slug))) return;
    if (!nameChanged && !slugChanged) return;
    setSaving(true);
    try {
      await apiFetch("/api/settings", {
        method: "PATCH",
        json: {
          ...(nameChanged ? { workspaceName: name.trim() } : {}),
          ...(slugChanged ? { workspaceSlug: slug.trim() } : {}),
        },
      });
      setSaved((prev) => (prev ? { ...prev, name: name.trim(), slug: slug.trim() } : prev));
      toast.success("Workspace details saved");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save the workspace details. Try again."));
    } finally {
      setSaving(false);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={2} />;

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="Workspace" description="Your workspace's name, address and plan." />

      {loadError || !saved ? (
        <ErrorState title="Couldn't load workspace settings" message={loadError ?? undefined} onRetry={load} />
      ) : (
        <>
          <form className="ui-card settings-card" onSubmit={save} noValidate>
            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <label htmlFor="ws-name" className="settings-row-label">Workspace name</label>
                  <p className="settings-row-desc">Shown to everyone in the workspace.</p>
                </div>
              </div>
              <div className="settings-row-control settings-row-control--field">
                <input
                  id="ws-name"
                  type="text"
                  className="ui-input settings-control-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => setTouched(true)}
                  disabled={!canManage}
                  maxLength={100}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "ws-name-error" : undefined}
                  placeholder="e.g. Acme Corp"
                />
                <FieldError id="ws-name-error" message={nameError} />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <label htmlFor="ws-slug" className="settings-row-label">Workspace slug</label>
                  <p className="settings-row-desc">A short ID for this workspace. Lowercase letters, numbers and hyphens.</p>
                </div>
              </div>
              <div className="settings-row-control settings-row-control--field">
                <input
                  id="ws-slug"
                  type="text"
                  className="ui-input settings-control-input"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase())}
                  disabled={!canManage}
                  maxLength={48}
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={slugError ? true : undefined}
                  aria-describedby={slugError ? "ws-slug-error" : undefined}
                  placeholder="e.g. acme-corp"
                />
                <FieldError id="ws-slug-error" message={slugError} />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><Building2 size={16} /></div>
                <div>
                  <p className="settings-row-label">Plan</p>
                  <p className="settings-row-desc">The plan saved on this workspace.</p>
                </div>
              </div>
              <div className="settings-row-control">
                <span className="ui-badge ui-badge--neutral settings-capitalize">{saved.plan || "Unknown"}</span>
              </div>
            </div>
            <div className="settings-card-footer">
              {canManage ? (
                <>
                  {(nameChanged || slugChanged) && (
                    <button
                      type="button"
                      className="ui-btn ui-btn--secondary"
                      onClick={() => { setName(saved.name); setSlug(saved.slug); setTouched(false); }}
                      disabled={saving}
                    >
                      Discard changes
                    </button>
                  )}
                  <button type="submit" className="ui-btn ui-btn--primary" disabled={saving || (!nameChanged && !slugChanged)}>
                    {saving ? "Saving…" : "Save workspace details"}
                  </button>
                </>
              ) : (
                <ReadOnlyNote>Only workspace admins can change these details.</ReadOnlyNote>
              )}
            </div>
          </form>

          <NotAvailableCard
            items={["Workspace logo"]}
            note={
              <>
                Plans and invoices are in <Link href="/dashboard/settings/billing">Billing</Link>. Data retention and
                deleting the workspace are in <Link href="/dashboard/settings/data">Data &amp; privacy</Link>.
              </>
            }
          />
        </>
      )}
      <BotsSection />
    </div>
  );
}

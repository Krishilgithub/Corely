"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, LogOut, Mail, Palette, Shield, User } from "lucide-react";
import { Select } from "@/components/ui/select";
import { ErrorState } from "@/components/ui/feedback";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { useAuth } from "../../lib/auth-context";
import { useTheme } from "../../../components/ThemeProvider";
import { ConnectedAccounts } from "./ConnectedAccounts";
import MfaSection from "./MfaSection";
import DigestPreferences from "./DigestPreferences";

// Layout and form styles come from app/dashboard/settings/settings-layout.css,
// so this page matches the Settings page.

type ProfileTab = "general" | "security";

const TABS: { id: ProfileTab; label: string; icon: typeof User }[] = [
  { id: "general", label: "General", icon: User },
  { id: "security", label: "Security", icon: Shield },
];

interface ProfileData {
  name: string | null;
  email: string;
  avatarUrl: string | null;
  preferences: { title?: string } | null;
}

function initialOf(name: string, email?: string) {
  return (name || email || "U").charAt(0).toUpperCase();
}

function validateAvatarUrl(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (!v.startsWith("https://")) return "The image address must start with https://";
  try {
    new URL(v);
  } catch {
    return "Enter a full image address, for example https://example.com/me.png";
  }
  if (v.length > 2048) return "That image address is too long.";
  return null;
}

/** Inline field error, linked to its input with aria-describedby. */
function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p id={id} className="settings-field-error" role="alert">
      {message}
    </p>
  );
}

function Avatar({
  url,
  name,
  email,
  small,
  onError,
}: {
  url: string;
  name: string;
  email?: string;
  small?: boolean;
  onError?: () => void;
}) {
  // Remember which address failed, so a new address gets a fresh try.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const cls = `profile-avatar${small ? " profile-avatar--sm" : ""}`;
  if (url && brokenUrl !== url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- any https address the person enters; not a known host
      <img
        src={url}
        alt=""
        className={`${cls} profile-avatar--img`}
        onError={() => { setBrokenUrl(url); onError?.(); }}
        referrerPolicy="no-referrer"
      />
    );
  }
  return <div className={cls} aria-hidden="true">{initialOf(name, email)}</div>;
}

export default function ProfilePage() {
  const { user, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<ProfileTab>("general");
  const tabRefs = useRef<Record<ProfileTab, HTMLButtonElement | null>>({ general: null, security: null });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ name: string; title: string; avatarUrl: string }>({ name: "", title: "", avatarUrl: "" });
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [generalTouched, setGeneralTouched] = useState(false);
  const [savingGeneral, setSavingGeneral] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [passwordServerError, setPasswordServerError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  // Open a tab from the address, e.g. /dashboard/profile?tab=security (linked from Settings).
  useEffect(() => {
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (tab === "security" || tab === "password") setActiveTab("security");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<ProfileData>("/api/settings");
      const next = {
        name: data.name || "",
        title: data.preferences?.title || "",
        avatarUrl: data.avatarUrl || "",
      };
      setSaved(next);
      setName(next.name);
      setTitle(next.title);
      setAvatarUrl(next.avatarUrl);
      setGeneralTouched(false);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // ── General ──
  const nameError = generalTouched && !name.trim() ? "Enter your full name." : null;
  const avatarError = validateAvatarUrl(avatarUrl) ?? (avatarBroken && avatarUrl.trim() ? "Couldn't load an image from that address. Check the link." : null);
  const generalDirty = name.trim() !== saved.name || title.trim() !== saved.title || avatarUrl.trim() !== saved.avatarUrl;

  // Pull to refresh (phones). Unsaved edits are kept: refresh only when nothing has changed.
  useRefreshHandler(() => (generalDirty ? undefined : load()));

  const saveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setGeneralTouched(true);
    if (!name.trim() || validateAvatarUrl(avatarUrl)) return;
    setSavingGeneral(true);
    try {
      await apiFetch("/api/settings", {
        method: "PATCH",
        json: { name: name.trim(), avatarUrl: avatarUrl.trim(), preferences: { title: title.trim() } },
      });
      setSaved({ name: name.trim(), title: title.trim(), avatarUrl: avatarUrl.trim() });
      toast.success("Profile saved");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save your profile. Try again."));
    } finally {
      setSavingGeneral(false);
    }
  };

  // ── Password ──
  const pwErrors = {
    current: passwordTouched && !currentPassword ? "Enter your current password." : null,
    next: !passwordTouched && !newPassword
      ? null
      : newPassword.length < 8
        ? "Use at least 8 characters."
        : newPassword === currentPassword
          ? "Choose a password that is different from your current one."
          : null,
    confirm: (passwordTouched || confirmPassword) && confirmPassword !== newPassword ? "The two new passwords don't match." : null,
  };

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordTouched(true);
    setPasswordServerError(null);
    if (!currentPassword || newPassword.length < 8 || newPassword === currentPassword || confirmPassword !== newPassword) return;
    setSavingPassword(true);
    try {
      await apiFetch("/api/settings/password", { method: "POST", json: { currentPassword, newPassword } });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordTouched(false);
      toast.success("Password changed");
    } catch (err) {
      const msg = errorMessage(err, "Couldn't change your password. Try again.");
      setPasswordServerError(msg);
      toast.error(msg);
    } finally {
      setSavingPassword(false);
    }
  };

  // ── Tabs: arrow keys move between tabs ──
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let next = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % TABS.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setActiveTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  };

  const displayName = saved.name || user?.name || "";

  return (
    <div className="settings-outer">
      <div className="settings-layout profile-layout">
        {/* Identity header */}
        <div className="settings-sidebar-header profile-identity">
          <Avatar url={saved.avatarUrl} name={displayName} email={user?.email} />
          <div className="profile-identity-text">
            <p className="type-eyebrow profile-identity-eyebrow">Your profile</p>
            <div className="profile-identity-name">
              <h1 className="type-title">{displayName || "Your profile"}</h1>
              {user?.roleName && <span className="ui-badge ui-badge--accent profile-identity-role">{user.roleName}</span>}
            </div>
            <p className="type-caption">
              {[saved.title, user?.email].filter(Boolean).join(" · ") || "Your personal account settings."}
            </p>
          </div>
        </div>

        {/* Mini-nav */}
        <nav className="settings-nav-list" aria-label="Profile sections">
          <div role="tablist" aria-label="Profile sections" aria-orientation="vertical" className="profile-tablist">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => { tabRefs.current[tab.id] = el; }}
                  type="button"
                  role="tab"
                  id={`profile-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`profile-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={onTabKeyDown}
                  className={`settings-nav-item ${selected ? "active" : ""}`}
                >
                  <Icon size={16} strokeWidth={1.9} className="settings-nav-icon" aria-hidden="true" />
                  <span className="settings-nav-label">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="settings-nav-divider" />

          <button type="button" onClick={logout} className="settings-nav-item settings-nav-item--danger">
            <LogOut size={16} className="settings-nav-icon" aria-hidden="true" /> Sign out
          </button>
        </nav>

        {/* Content Area */}
        <div className="settings-main-col">
          {/* Phones: the sections as a segmented control (the mini-nav is hidden) */}
          <div className="profile-mobile-only profile-segments">
            <SegmentedControl
              label="Profile sections"
              fullWidth
              value={activeTab}
              onChange={setActiveTab}
              segments={TABS.map((t) => ({ value: t.id, label: t.label }))}
            />
          </div>

          {loading ? (
            <div className="settings-stack" aria-busy="true">
              <span className="sr-only">Loading your profile…</span>
              <div className="ui-skeleton" style={{ height: 320, borderRadius: 16 }} />
            </div>
          ) : loadError ? (
            <ErrorState title="Couldn't load your profile" message={loadError} onRetry={load} />
          ) : (
            <div
              key={activeTab}
              className="settings-stack"
              role="tabpanel"
              id={`profile-panel-${activeTab}`}
              aria-labelledby={`profile-tab-${activeTab}`}
            >
              {activeTab === "general" && (
                <>
                  <form className="ui-card settings-card" onSubmit={saveGeneral} noValidate>
                    <div className="ui-card-header">
                      <div className="settings-card-heading">
                        <h2 className="type-heading">Profile</h2>
                        <p className="type-caption">How you appear to others in this workspace.</p>
                      </div>
                    </div>

                    <div className="settings-row">
                      <div className="settings-row-left">
                        <Avatar
                          url={validateAvatarUrl(avatarUrl) ? "" : avatarUrl.trim()}
                          name={name || displayName}
                          email={user?.email}
                          small
                          onError={() => setAvatarBroken(true)}
                        />
                        <div>
                          <label htmlFor="profile-avatar" className="settings-row-label">Profile picture</label>
                          <p className="settings-row-desc">Paste the address of an image (https). Leave empty to show your initial.</p>
                        </div>
                      </div>
                      <div className="settings-row-control settings-row-control--field">
                        <input
                          id="profile-avatar"
                          type="url"
                          inputMode="url"
                          className="ui-input settings-control-input"
                          placeholder="https://example.com/me.png"
                          value={avatarUrl}
                          onChange={(e) => { setAvatarUrl(e.target.value); setAvatarBroken(false); }}
                          aria-invalid={avatarError ? true : undefined}
                          aria-describedby={avatarError ? "profile-avatar-error" : undefined}
                        />
                        <FieldError id="profile-avatar-error" message={avatarError} />
                        {avatarUrl.trim() && (
                          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => { setAvatarUrl(""); setAvatarBroken(false); }}>
                            Remove picture
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div><label htmlFor="profile-name" className="settings-row-label">Full name</label></div>
                      </div>
                      <div className="settings-row-control settings-row-control--field">
                        <input
                          id="profile-name"
                          type="text"
                          autoComplete="name"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          onBlur={() => setGeneralTouched(true)}
                          maxLength={100}
                          required
                          className="ui-input settings-control-input"
                          aria-invalid={nameError ? true : undefined}
                          aria-describedby={nameError ? "profile-name-error" : undefined}
                        />
                        <FieldError id="profile-name-error" message={nameError} />
                      </div>
                    </div>

                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div>
                          <label htmlFor="profile-email" className="settings-row-label">Email address</label>
                          <p className="settings-row-desc">Your sign-in email can&apos;t be changed here.</p>
                        </div>
                      </div>
                      <div className="settings-row-control">
                        <div className="settings-input-wrap settings-input-wrap--lead">
                          <input id="profile-email" type="email" value={user?.email || ""} disabled readOnly className="ui-input" />
                          <Mail size={16} className="settings-input-lead-icon" aria-hidden="true" />
                        </div>
                      </div>
                    </div>

                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div>
                          <label htmlFor="profile-title" className="settings-row-label">Job title</label>
                          <p className="settings-row-desc">Optional. Shown under your name on this page.</p>
                        </div>
                      </div>
                      <div className="settings-row-control">
                        <input
                          id="profile-title"
                          type="text"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          maxLength={100}
                          placeholder="e.g. Software Engineer"
                          className="ui-input settings-control-input"
                        />
                      </div>
                    </div>

                    <div className="settings-card-footer">
                      {generalDirty && (
                        <button
                          type="button"
                          className="ui-btn ui-btn--secondary"
                          disabled={savingGeneral}
                          onClick={() => { setName(saved.name); setTitle(saved.title); setAvatarUrl(saved.avatarUrl); setAvatarBroken(false); setGeneralTouched(false); }}
                        >
                          Discard changes
                        </button>
                      )}
                      <button type="submit" disabled={savingGeneral || !generalDirty} className="ui-btn ui-btn--primary">
                        {savingGeneral ? "Saving…" : "Save profile"}
                      </button>
                    </div>
                  </form>

                  <div className="ui-card settings-card">
                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div className="settings-row-icon" aria-hidden="true"><Palette size={16} /></div>
                        <div>
                          <p className="settings-row-label" id="appearance-label">Appearance</p>
                          <p className="settings-row-desc">Applies straight away on this device.</p>
                        </div>
                      </div>
                      <div className="settings-row-control">
                        <Select
                          className="settings-select"
                          aria-label="Appearance"
                          value={theme}
                          onChange={(v) => setTheme(v as "light" | "dark" | "system")}
                          options={[
                            { value: "light", label: "Light" },
                            { value: "dark", label: "Dark" },
                            { value: "system", label: "Match my system" },
                          ]}
                        />
                      </div>
                    </div>
                  </div>

                  <ConnectedAccounts />
                  <DigestPreferences />
                </>
              )}

              {activeTab === "security" && (
                <>
                  <form className="ui-card settings-card" onSubmit={savePassword} noValidate>
                    <div className="ui-card-header">
                      <div className="settings-card-heading">
                        <h2 className="type-heading">Change password</h2>
                        <p className="type-caption">Use at least 8 characters. A long, random password is safest.</p>
                      </div>
                      <button
                        type="button"
                        className="ui-btn ui-btn--ghost ui-btn--sm"
                        onClick={() => setShowPasswords((s) => !s)}
                        aria-pressed={showPasswords}
                      >
                        {showPasswords ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                        {showPasswords ? "Hide passwords" : "Show passwords"}
                      </button>
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div><label htmlFor="current-password" className="settings-row-label">Current password</label></div>
                      </div>
                      <div className="settings-row-control settings-row-control--field">
                        <input
                          id="current-password"
                          type={showPasswords ? "text" : "password"}
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={(e) => { setCurrentPassword(e.target.value); setPasswordServerError(null); }}
                          className="ui-input settings-control-input"
                          aria-invalid={pwErrors.current || passwordServerError ? true : undefined}
                          aria-describedby={pwErrors.current ? "current-password-error" : passwordServerError ? "password-server-error" : undefined}
                        />
                        <FieldError id="current-password-error" message={pwErrors.current} />
                      </div>
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div><label htmlFor="new-password" className="settings-row-label">New password</label></div>
                      </div>
                      <div className="settings-row-control settings-row-control--field">
                        <input
                          id="new-password"
                          type={showPasswords ? "text" : "password"}
                          autoComplete="new-password"
                          minLength={8}
                          value={newPassword}
                          onChange={(e) => { setNewPassword(e.target.value); setPasswordServerError(null); }}
                          className="ui-input settings-control-input"
                          aria-invalid={pwErrors.next ? true : undefined}
                          aria-describedby={pwErrors.next ? "new-password-error" : undefined}
                        />
                        <FieldError id="new-password-error" message={pwErrors.next} />
                      </div>
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-left">
                        <div><label htmlFor="confirm-password" className="settings-row-label">Confirm new password</label></div>
                      </div>
                      <div className="settings-row-control settings-row-control--field">
                        <input
                          id="confirm-password"
                          type={showPasswords ? "text" : "password"}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="ui-input settings-control-input"
                          aria-invalid={pwErrors.confirm ? true : undefined}
                          aria-describedby={pwErrors.confirm ? "confirm-password-error" : undefined}
                        />
                        <FieldError id="confirm-password-error" message={pwErrors.confirm} />
                      </div>
                    </div>
                    {passwordServerError && (
                      <div className="settings-card-body settings-card-body--tight">
                        <FieldError id="password-server-error" message={passwordServerError} />
                      </div>
                    )}
                    <div className="settings-card-footer">
                      <button type="submit" disabled={savingPassword} className="ui-btn ui-btn--primary">
                        {savingPassword ? "Changing…" : "Change password"}
                      </button>
                    </div>
                  </form>

                  <MfaSection />

                  <section className="ui-card settings-card settings-unavailable" aria-label="Not available yet">
                    <div className="settings-unavailable__body">
                      <span className="settings-row-icon" aria-hidden="true"><Shield size={16} /></span>
                      <div className="settings-unavailable__text">
                        <p className="settings-row-label">Not available yet</p>
                        <ul className="settings-unavailable__list">
                          <li>Deleting your own account</li>
                        </ul>
                        <p className="settings-row-desc">
                          To leave a workspace, open the workspace switcher and choose Leave. A workspace admin can also remove you in Settings, Members.
                        </p>
                      </div>
                    </div>
                  </section>
                </>
              )}
            </div>
          )}

          <div className="profile-mobile-only profile-signout">
            <ListGroup>
              <ListRow icon={LogOut} tone="red" label="Sign out" destructive chevron={false} onClick={logout} />
            </ListGroup>
          </div>
        </div>
      </div>
    </div>
  );
}

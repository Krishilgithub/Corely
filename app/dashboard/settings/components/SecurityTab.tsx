"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, Fingerprint, KeyRound, LogOut, Mail, Monitor, ShieldCheck, Smartphone, Tablet, type LucideIcon } from "lucide-react";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { ErrorState, Switch } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateTime, ReadOnlyNote, SettingsSectionHead } from "./shared";

interface DeviceSession {
  id: string;
  current: boolean;
  label: string;
  device: "phone" | "tablet" | "desktop" | "unknown";
  ip: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

/** Signed-in devices shown before "Show more". */
const DEVICES_FOLDED = 6;

const DEVICE_ICON: Record<DeviceSession["device"], LucideIcon> = {
  phone: Smartphone,
  tablet: Tablet,
  desktop: Monitor,
  unknown: Monitor,
};

/** "Active now", "12 min ago", "3 hr ago", else a date. */
function lastActive(s: DeviceSession): string {
  if (s.current) return "Active now";
  const at = new Date(s.lastSeenAt ?? s.createdAt).getTime();
  if (Number.isNaN(at)) return "—";
  const mins = Math.round((Date.now() - at) / 60000);
  if (mins < 10) return "Active now";
  if (mins < 60) return `Active ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Active ${hours} hr ago`;
  return `Active ${formatDateTime(new Date(at))}`;
}

function details(s: DeviceSession): string {
  return [lastActive(s), `signed in ${formatDateTime(s.createdAt)}`, s.ip && s.ip !== "unknown" ? `IP ${s.ip}` : null]
    .filter(Boolean)
    .join(" · ");
}

export default function SecurityTab() {
  const compact = useIsCompact();

  return (
    <div className="settings-stack">
      <SettingsSectionHead title="Security" description="How people sign in, the workspace's sign-in policy, and where you're signed in." />

      {compact ? (
        <ListGroup
          title="Sign-in"
          footer="People sign in with their email and password (plus two-factor if they turned it on), or with SSO. Each person manages their own password and two-factor on their profile."
        >
          <ListRow icon={Mail} tone="blue" label="Email and password" value="On" />
          <ListRow icon={KeyRound} tone="slate" label="Change your password" href="/dashboard/profile?tab=security" />
        </ListGroup>
      ) : (
        <div className="ui-card settings-card">
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><KeyRound size={16} /></div>
              <div>
                <p className="settings-row-label">Email and password sign-in</p>
                <p className="settings-row-desc">
                  People sign in with their email and password (plus a code from an authenticator app when two-factor is on), or with single sign-on.
                  Each person manages their own password and two-factor on their profile. Changing or resetting a password signs out the other devices.
                </p>
              </div>
            </div>
            <div className="settings-row-control">
              <Link href="/dashboard/profile?tab=security" className="ui-btn ui-btn--secondary">
                Password and two-factor
              </Link>
            </div>
          </div>
        </div>
      )}

      <SignInPolicy />

      <SignedInDevices />
    </div>
  );
}

interface SecurityPolicy {
  requireMfa: boolean;
  canManage: boolean;
  sso: { name: string; type: string; enforced: boolean } | null;
  mfa: { enrolled: number; total: number } | null;
}

/** Workspace sign-in policy: "Require two-factor authentication" and the SSO status (ENT-07). */
function SignInPolicy() {
  const compact = useIsCompact();
  const confirm = useConfirm();
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPolicy(await apiFetch<SecurityPolicy>("/api/settings/security"));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useRefreshHandler(() => load());

  const toggle = async (next: boolean) => {
    if (!policy) return;
    if (next) {
      const ok = await confirm({
        title: "Require two-factor authentication?",
        description: "Everyone who signs in with a password must set up an authenticator app on their next sign-in. People who sign in with SSO use your identity provider's MFA instead.",
        confirmLabel: "Require it",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await apiFetch("/api/settings/security", { method: "PATCH", json: { requireMfa: next } });
      setPolicy({ ...policy, requireMfa: next });
      toast.success(next ? "Two-factor authentication is now required" : "Two-factor authentication is no longer required");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't change the setting."));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <ErrorState title="Couldn't load the sign-in policy" message={error} onRetry={load} />;
  if (!policy) return <div className="ui-skeleton" style={{ height: 120, borderRadius: 12 }} aria-busy="true" />;

  const ssoValue = policy.sso ? (policy.sso.enforced ? "Required" : "On") : "Off";
  const ssoHint = policy.sso
    ? `${policy.sso.name} (${policy.sso.type.toUpperCase()})${policy.sso.enforced ? ": password sign-in is blocked for your verified domains" : ""}`
    : "Let people sign in with Okta, Microsoft Entra ID or Google Workspace.";
  const mfaHint = policy.mfa ? `${policy.mfa.enrolled} of ${policy.mfa.total} people have it on.` : undefined;

  if (compact) {
    return (
      <ListGroup
        title="Sign-in policy"
        footer={policy.canManage ? "SSO sign-ins rely on your identity provider's MFA." : "Only workspace admins can change these."}
      >
        <div className="ui-list-row">
          <span className="ui-list-row__main">
            <span className="ui-list-row__text">
              <span className="ui-list-row__label">Require two-factor</span>
              {mfaHint && <span className="ui-list-row__hint">{mfaHint}</span>}
            </span>
            <span className="ui-list-row__value">
              <Switch checked={policy.requireMfa} onCheckedChange={toggle} disabled={!policy.canManage || saving} label="Require two-factor authentication" />
            </span>
          </span>
        </div>
        <ListRow icon={Fingerprint} tone="blue" label="Single sign-on" hint={ssoHint} value={ssoValue} href={policy.canManage ? "/dashboard/settings/sso" : undefined} />
        <ListRow icon={ShieldCheck} tone="green" label="Your two-factor" href="/dashboard/profile?tab=security" />
      </ListGroup>
    );
  }

  return (
    <div className="ui-card settings-card">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <p className="type-heading">Sign-in policy</p>
          <p className="type-caption">Rules for everyone in this workspace.</p>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-left">
          <div className="settings-row-icon" aria-hidden="true"><ShieldCheck size={16} /></div>
          <div>
            <p className="settings-row-label" id="require-mfa-label">Require two-factor authentication</p>
            <p className="settings-row-desc">
              People who sign in with a password must use an authenticator app; anyone without one sets it up on their next sign-in.
              {mfaHint ? ` ${mfaHint}` : ""} SSO sign-ins rely on your identity provider&apos;s MFA.
            </p>
          </div>
        </div>
        <div className="settings-row-control">
          <Switch checked={policy.requireMfa} onCheckedChange={toggle} disabled={!policy.canManage || saving} label="Require two-factor authentication" />
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-row-left">
          <div className="settings-row-icon" aria-hidden="true"><Fingerprint size={16} /></div>
          <div>
            <p className="settings-row-label">Single sign-on <StatusBadge tone={policy.sso ? "success" : "neutral"}>{ssoValue}</StatusBadge></p>
            <p className="settings-row-desc">{ssoHint}</p>
          </div>
        </div>
        {policy.canManage && (
          <div className="settings-row-control">
            <Link href="/dashboard/settings/sso" className="ui-btn ui-btn--secondary">Manage SSO</Link>
          </div>
        )}
      </div>
      {!policy.canManage && (
        <div className="settings-card-body settings-card-body--tight">
          <ReadOnlyNote>Only workspace admins can change the sign-in policy.</ReadOnlyNote>
        </div>
      )}
    </div>
  );
}

/** The signed-in person's own sessions, with "Sign out" per device and for all other devices. */
function SignedInDevices() {
  const compact = useIsCompact();
  const confirm = useConfirm();
  const router = useRouter();
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ sessions: DeviceSession[] }>("/api/sessions");
      setSessions(data.sessions || []);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useRefreshHandler(() => load(true));

  const others = sessions.filter((s) => !s.current);
  // Long lists (many browsers, many sign-ins) start folded; the current device always shows.
  const [showAll, setShowAll] = useState(false);
  const ordered = [...sessions.filter((s) => s.current), ...others];
  const visible = showAll ? ordered : ordered.slice(0, DEVICES_FOLDED);
  const hiddenCount = ordered.length - visible.length;

  const signOut = async (s: DeviceSession) => {
    const ok = await confirm({
      title: s.current ? "Sign out of this device?" : `Sign out ${s.label}?`,
      description: s.current
        ? "You'll go back to the sign-in page."
        : "That device is signed out right away and has to sign in again to use Noviant.",
      confirmLabel: "Sign out",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(s.id);
    try {
      await apiFetch(`/api/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      if (s.current) {
        router.push("/login");
        router.refresh();
        return;
      }
      setSessions((prev) => prev.filter((x) => x.id !== s.id));
      toast.success(`Signed out ${s.label}`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't sign that device out. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  const signOutOthers = async () => {
    const ok = await confirm({
      title: "Sign out all other devices?",
      description: `${others.length} other device${others.length === 1 ? "" : "s"} will be signed out right away. This device stays signed in.`,
      confirmLabel: "Sign out others",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId("others");
    try {
      const data = await apiFetch<{ revoked: number }>("/api/sessions/revoke-others", { method: "POST" });
      setSessions((prev) => prev.filter((x) => x.current));
      toast.success(`Signed out ${data.revoked} other device${data.revoked === 1 ? "" : "s"}`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't sign the other devices out. Try again."));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <div className="ui-skeleton" style={{ height: 140, borderRadius: 12 }} aria-busy="true" />;
  }
  if (loadError) {
    return <ErrorState title="Couldn't load your signed-in devices" message={loadError} onRetry={() => load()} />;
  }

  if (compact) {
    return (
      <>
        <ListGroup
          title="Signed-in devices"
          footer="Tap a device to sign it out. Sign-ins last 24 hours."
        >
          {visible.map((s) => (
            <ListRow
              key={s.id}
              icon={DEVICE_ICON[s.device]}
              tone={s.current ? "green" : "slate"}
              label={s.label}
              hint={[lastActive(s), s.ip && s.ip !== "unknown" ? s.ip : null].filter(Boolean).join(" · ")}
              value={s.current ? "This device" : busyId === s.id ? "Signing out…" : undefined}
              onClick={s.current || busyId ? undefined : () => void signOut(s)}
            />
          ))}
          {hiddenCount > 0 && (
            <ListRow icon={ChevronDown} tone="slate" label={`Show ${hiddenCount} more`} chevron={false} onClick={() => setShowAll(true)} />
          )}
        </ListGroup>
        {others.length > 0 && (
          <ListGroup>
            <ListRow
              icon={LogOut}
              tone="red"
              destructive
              chevron={false}
              label={busyId === "others" ? "Signing out…" : "Sign out all other devices"}
              onClick={busyId ? undefined : () => void signOutOthers()}
            />
          </ListGroup>
        )}
      </>
    );
  }

  return (
    <div className="ui-card settings-card">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <p className="type-heading">Signed-in devices</p>
          <p className="type-caption">
            Where your account is signed in now ({sessions.length}). Sign out anything you don&apos;t recognise, then change your password.
          </p>
        </div>
        <button
          type="button"
          className="ui-btn ui-btn--secondary ui-btn--sm settings-danger-outline"
          onClick={signOutOthers}
          disabled={others.length === 0 || busyId !== null}
        >
          <LogOut size={15} aria-hidden="true" /> {busyId === "others" ? "Signing out…" : "Sign out all other devices"}
        </button>
      </div>
      {visible.map((s) => {
        const Icon = DEVICE_ICON[s.device];
        return (
          <div key={s.id} className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><Icon size={16} /></div>
              <div>
                <p className="settings-row-label">
                  {s.label}{" "}
                  {s.current && <StatusBadge tone="success">This device</StatusBadge>}
                </p>
                <p className="settings-row-desc">{details(s)}</p>
              </div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost"
                onClick={() => signOut(s)}
                disabled={busyId !== null}
              >
                <LogOut size={16} aria-hidden="true" /> {busyId === s.id ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </div>
        );
      })}
      {hiddenCount > 0 && (
        <div className="settings-card-footer settings-card-footer--start">
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setShowAll(true)}>
            <ChevronDown size={15} aria-hidden="true" /> Show {hiddenCount} more {hiddenCount === 1 ? "device" : "devices"}
          </button>
        </div>
      )}
    </div>
  );
}

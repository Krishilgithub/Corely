"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import { Building2, Check, ChevronsUpDown, FlaskConical, LogOut, Plus } from "lucide-react";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { useConfirm } from "@/components/ui/confirm";

export interface WorkspaceOption {
  id: string;
  name: string;
  slug: string;
  plan: string;
  roleName: string;
  active: boolean;
  /** A demo workspace with sample data (lib/demo). */
  demo?: boolean;
}

/** The caller's workspaces (GET /api/workspaces). */
export function useWorkspaces() {
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[] | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await apiFetch<{ workspaces: WorkspaceOption[] }>("/api/workspaces");
      setWorkspaces(d.workspaces);
    } catch {
      setWorkspaces((prev) => prev ?? []);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return { workspaces, reload: load };
}

/**
 * Moves this device into another workspace. The session is re-issued server side, so a full page
 * load starts every page in the new workspace. A workspace that requires SSO sends the browser to
 * its identity provider instead.
 */
export async function switchWorkspace(id: string): Promise<void> {
  const res = await fetch("/api/workspaces/switch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: id }),
  });
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string; ssoUrl?: string } | null;
  if (res.status === 409 && body?.code === "sso_required" && body.ssoUrl) {
    window.location.assign(body.ssoUrl);
    return;
  }
  if (!res.ok) throw new ApiError(body?.error || "Couldn't switch workspace. Try again.", res.status);
  window.location.assign("/dashboard");
}

/** Leaves a workspace after confirming; reloads into whichever workspace stays active. */
export async function leaveWorkspace(ws: WorkspaceOption, confirm: ReturnType<typeof useConfirm>) {
  const ok = await confirm({
    title: `Leave ${ws.name}?`,
    description: "You lose access to it straight away. An admin there can invite you again.",
    confirmLabel: "Leave workspace",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await apiFetch("/api/workspaces/leave", { method: "POST", json: { workspaceId: ws.id } });
    window.location.assign("/dashboard");
  } catch (err) {
    toast.error(errorMessage(err, "Couldn't leave the workspace."));
  }
}

/**
 * Opens the caller's demo workspace (sample data, simulated actions), creating it the first time,
 * and lands on the Pipeline page.
 */
async function openDemoWorkspace() {
  try {
    await apiFetch("/api/demo", { method: "POST" });
    window.location.assign("/dashboard/pipeline");
  } catch (err) {
    toast.error("Couldn't open the demo workspace", { description: errorMessage(err) });
  }
}

/** "Create workspace": a new workspace with you as Admin; switches into it. */
export function CreateWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Enter a workspace name.");
    setSaving(true);
    try {
      await apiFetch("/api/workspaces", { method: "POST", json: { name: name.trim() } });
      window.location.assign("/dashboard");
    } catch (err) {
      setError(errorMessage(err, "Couldn't create the workspace."));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="sm"
      title="Create workspace"
      description="A separate space with its own sources, members and settings. You'll be its admin."
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="create-workspace-form" className="ui-btn ui-btn--primary" disabled={saving}>
            {saving ? "Creating…" : "Create workspace"}
          </button>
        </>
      }
    >
      <form id="create-workspace-form" className="settings-form" onSubmit={submit} noValidate>
        <div className="settings-field">
          <label htmlFor="new-workspace-name" className="settings-row-label">Workspace name</label>
          <input
            id="new-workspace-name"
            className="ui-input"
            value={name}
            maxLength={100}
            placeholder="Acme Europe"
            onChange={(e) => { setName(e.target.value); setError(null); }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "new-workspace-error" : undefined}
          />
          {error && <p id="new-workspace-error" className="settings-field-error" role="alert">{error}</p>}
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Desktop workspace switcher: the active workspace's name, opening a menu to switch, create or leave.
 * variant "sidebar" (top of the desktop sidebar): a full-width card with the workspace initial and a
 * subtitle line; in the collapsed rail only the initial shows. variant "topbar": a compact button.
 */
export function DesktopWorkspaceSwitcher({
  currentName,
  variant = "topbar",
  subtitle,
}: {
  currentName: string;
  variant?: "topbar" | "sidebar";
  subtitle?: string;
}) {
  const { workspaces } = useWorkspaces();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    const id = requestAnimationFrame(() => menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"],[role="menuitem"]')?.focus());
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      cancelAnimationFrame(id);
    };
  }, [open]);

  const onMenuKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"],[role="menuitem"]'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = (i + 1) % items.length;
    else if (e.key === "ArrowUp") next = (i - 1 + items.length) % items.length;
    if (next >= 0) {
      e.preventDefault();
      items[next].focus();
    }
  };

  const pick = async (ws: WorkspaceOption) => {
    if (ws.active) return setOpen(false);
    setBusyId(ws.id);
    try {
      await switchWorkspace(ws.id);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusyId(null);
    }
  };

  const active = workspaces?.find((w) => w.active);

  return (
    <div className="db-popover-anchor" ref={ref}>
      {variant === "sidebar" ? (
        <button
          type="button"
          className="db-ws-card"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${currentName}: switch workspace`}
          title={`${currentName}: switch workspace`}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="db-ws-initial" aria-hidden="true">{(currentName.trim().charAt(0) || "W").toUpperCase()}</span>
          <span className="db-ws-text">
            <span className="db-ws-name">{currentName}</span>
            {subtitle && <span className="db-ws-sub">{subtitle}</span>}
          </span>
          <ChevronsUpDown className="db-ws-chevron" size={14} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          className="db-ws-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          title={`${currentName}: switch workspace`}
          onClick={() => setOpen((v) => !v)}
        >
          <Building2 size={16} aria-hidden="true" />
          <span>{currentName}</span>
          <ChevronsUpDown size={14} aria-hidden="true" />
        </button>
      )}
      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            role="menu"
            aria-label="Workspaces"
            className={variant === "sidebar" ? "db-popover ui-popover db-ws-menu" : "db-popover ui-popover"}
            style={variant === "sidebar" ? undefined : { left: 0, right: "auto", width: 280, padding: 6 }}
            onKeyDown={onMenuKeys}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            <p className="type-caption" style={{ padding: "6px 12px 4px" }}>Your workspaces</p>
            {workspaces === null ? (
              <div className="ui-skeleton" style={{ height: 36, margin: 6, borderRadius: 8 }} />
            ) : (
              workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={ws.active}
                  className="ui-menu-item"
                  onClick={() => pick(ws)}
                  disabled={busyId !== null}
                >
                  <Building2 aria-hidden="true" />
                  <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ws.name}</span>
                    <span className="type-caption" style={{ fontWeight: 400 }}>{busyId === ws.id ? "Switching…" : ws.roleName}</span>
                  </span>
                  {ws.demo && <span className="ui-badge ui-badge--neutral">Demo</span>}
                  {ws.active && <Check aria-label="Current workspace" />}
                </button>
              ))
            )}
            <div style={{ borderTop: "1px solid var(--hairline)", margin: "6px 0 0", paddingTop: 6 }} role="presentation">
              <button type="button" role="menuitem" className="ui-menu-item" onClick={() => { setOpen(false); setCreating(true); }}>
                <Plus aria-hidden="true" /> Create workspace
              </button>
              {workspaces && !workspaces.some((w) => w.demo) && (
                <button type="button" role="menuitem" className="ui-menu-item" disabled={busyId !== null} onClick={() => { setBusyId("demo"); void openDemoWorkspace().finally(() => setBusyId(null)); }}>
                  <FlaskConical aria-hidden="true" /> {busyId === "demo" ? "Opening demo…" : "Open demo workspace"}
                </button>
              )}
              {active && (workspaces?.length ?? 0) > 1 && (
                <button type="button" role="menuitem" className="ui-menu-item ui-menu-item--danger" onClick={() => { setOpen(false); leaveWorkspace(active, confirm); }}>
                  <LogOut aria-hidden="true" /> Leave {active.name}
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

/** Phone Menu: the workspaces as rows (tap to switch), plus Create and Leave. */
export function MobileWorkspaceRows({ planHint }: { planHint: string }) {
  const { workspaces } = useWorkspaces();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const active = workspaces?.find((w) => w.active);

  const pick = async (ws: WorkspaceOption) => {
    if (ws.active || busyId) return;
    setBusyId(ws.id);
    try {
      await switchWorkspace(ws.id);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusyId(null);
    }
  };

  return (
    <>
      <ListGroup title="Workspaces" footer={workspaces && workspaces.length > 1 ? "Tap a workspace to switch to it." : undefined}>
        {(workspaces ?? []).map((ws) => (
          <ListRow
            key={ws.id}
            icon={Building2}
            tone={ws.active ? "accent" : "slate"}
            label={ws.name}
            hint={ws.active ? planHint : busyId === ws.id ? "Switching…" : ws.demo ? `Demo · ${ws.roleName}` : ws.roleName}
            value={ws.active ? <Check size={18} aria-label="Current workspace" /> : undefined}
            chevron={!ws.active}
            onClick={ws.active ? undefined : () => pick(ws)}
          />
        ))}
        {workspaces === null && <ListRow icon={Building2} tone="slate" label="Loading workspaces…" />}
        <ListRow icon={Plus} tone="accent" label="Create workspace" chevron={false} onClick={() => setCreating(true)} />
        {workspaces && !workspaces.some((w) => w.demo) && (
          <ListRow icon={FlaskConical} tone="violet" label="Open demo workspace" chevron={false} onClick={() => void openDemoWorkspace()} />
        )}
        {active && (workspaces?.length ?? 0) > 1 && (
          <ListRow icon={LogOut} tone="red" label={`Leave ${active.name}`} destructive chevron={false} onClick={() => leaveWorkspace(active, confirm)} />
        )}
      </ListGroup>
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

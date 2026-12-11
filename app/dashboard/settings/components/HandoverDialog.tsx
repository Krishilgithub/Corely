"use client";

import Link from "next/link";
import { Workflow as WorkflowIcon } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { SourceLogo } from "@/components/ui/source-logo";

export interface Ownership {
  automations: { id: string; title: string; enabled: boolean }[];
  sources: { id: string; name: string; type: string; status: string }[];
}

export type HandoverAction = "deactivate" | "remove";

/** True when there is something to hand over or warn about before the person goes. */
export function ownsAnything(o: Ownership | null | undefined): boolean {
  return !!o && (o.automations.length > 0 || o.sources.length > 0);
}

/**
 * The server refuses to remove someone who still has connected sources here (they use that
 * person's own sign-in). Deactivating is allowed: their sources keep syncing until disconnected.
 */
export function removalBlocked(action: HandoverAction, o: Ownership): boolean {
  return action === "remove" && o.sources.length > 0;
}

const MAX_LISTED = 5;

export function sourcesNote(count: number, who: string, blocked: boolean): string {
  const one = count === 1;
  const uses = one ? `It uses ${who}'s own sign-in, so it can't be moved.` : `These use ${who}'s own sign-in, so they can't be moved.`;
  if (blocked) return `${uses} Disconnect ${one ? "it" : "them"} in Sources, or have someone reconnect the tool, before removing ${who}.`;
  return `${uses} ${one ? "It keeps" : "They keep"} syncing until someone disconnects ${one ? "it" : "them"}.`;
}

/**
 * Shown instead of the plain confirm when the person being deactivated or removed owns
 * automations or sources. Automations move to the chosen owner (POST …/handover) before the
 * action runs, so scheduled runs don't keep running as someone who has left.
 */
export function HandoverDialog({
  open,
  action,
  who,
  ownership,
  owners,
  newOwnerId,
  onNewOwnerChange,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  action: HandoverAction;
  who: string;
  ownership: Ownership;
  /** Active members who can take over (the person leaving is not among them). */
  owners: { id: string; label: string }[];
  newOwnerId: string;
  onNewOwnerChange: (id: string) => void;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { automations, sources } = ownership;
  const blocked = removalBlocked(action, ownership);
  const verb = action === "deactivate" ? "Deactivate" : "Remove";
  const confirmLabel = automations.length > 0 ? `Hand over and ${verb.toLowerCase()}` : verb;
  const needsOwner = automations.length > 0 && !newOwnerId;

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      dismissible={!busy}
      title={action === "deactivate" ? `Deactivate ${who}?` : `Remove ${who} from the workspace?`}
      description={
        action === "deactivate"
          ? `${who} is signed out right away and can't use this workspace until someone reactivates them.`
          : `${who} loses access to this workspace and is taken out of its teams.`
      }
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="ui-btn ui-btn--danger-solid" onClick={onConfirm} disabled={busy || blocked || needsOwner} aria-busy={busy}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="hnd">
        {automations.length > 0 && (
          <section className="hnd-block" aria-labelledby="hnd-auto">
            <p id="hnd-auto" className="settings-row-label">
              {automations.length} {automations.length === 1 ? "automation" : "automations"} to hand over
            </p>
            <p className="settings-row-desc">Scheduled and event runs act as their owner. Pick who owns them from now on.</p>
            <ul className="hnd-list">
              {automations.slice(0, MAX_LISTED).map((a) => (
                <li key={a.id}>
                  <WorkflowIcon size={14} aria-hidden="true" />
                  <span className="hnd-name">{a.title}</span>
                  {!a.enabled && <span className="hnd-muted">Off</span>}
                </li>
              ))}
              {automations.length > MAX_LISTED && <li className="hnd-muted">and {automations.length - MAX_LISTED} more</li>}
            </ul>
            <div className="hnd-owner">
              <label className="settings-row-label" htmlFor="hnd-owner">
                New owner
              </label>
              <Select
                id="hnd-owner"
                aria-label="New owner"
                value={newOwnerId}
                onChange={onNewOwnerChange}
                options={owners.map((o) => ({ value: o.id, label: o.label }))}
                placeholder="Pick a member"
                searchable={owners.length > 8}
                menuWidth={280}
              />
            </div>
          </section>
        )}

        {sources.length > 0 && (
          <section className="hnd-block" aria-labelledby="hnd-src">
            <p id="hnd-src" className="settings-row-label">
              {sources.length} connected {sources.length === 1 ? "source" : "sources"}
            </p>
            <p className="settings-row-desc">
              {sourcesNote(sources.length, who, blocked)}
            </p>
            <ul className="hnd-list">
              {sources.slice(0, MAX_LISTED).map((s) => (
                <li key={s.id}>
                  <SourceLogo type={s.type} size={14} tileSize={20} />
                  <span className="hnd-name">{s.name}</span>
                </li>
              ))}
              {sources.length > MAX_LISTED && <li className="hnd-muted">and {sources.length - MAX_LISTED} more</li>}
            </ul>
            {blocked && (
              <Link href="/dashboard/sources" className="hnd-link">
                Open Sources
              </Link>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}

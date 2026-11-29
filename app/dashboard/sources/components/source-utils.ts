import type { StatusTone } from "@/components/ui/status-badge";

/** A source row as GET /api/sources returns it. */
export interface Source {
  id: string;
  name: string;
  type: string;
  status: "idle" | "syncing" | "synced" | "error";
  itemsIndexed: number;
  lastSyncedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  /** Last time the row changed. Used to spot syncs that stopped reporting. */
  updatedAt?: string;
  config: Record<string, unknown> | null;
}

/** Source types that have a sync connector (see app/api/sources/[sourceId]/sync). */
export const SYNCABLE_TYPES = ["google_drive", "notion", "gmail", "github", "slack", "linear"] as const;

export function isSyncable(type: string) {
  return (SYNCABLE_TYPES as readonly string[]).includes(type);
}

/** The sync route lets a new sync start once a running one has been silent this long. */
export const STALE_SYNC_MS = 15 * 60 * 1000;

/**
 * What the status column shows. It is derived, not copied, from `status` so the
 * page never claims a sync happened when it did not:
 * - "never":   no sync has finished yet (even if the row says "synced").
 * - "stalled": marked syncing but silent for 15+ minutes, so it has most likely died.
 * - "uploads": the manual-upload source, which has no sync.
 */
export type DisplayStatus = "syncing" | "stalled" | "error" | "never" | "synced" | "uploads";

export const DISPLAY_STATUS: Record<DisplayStatus, { label: string; tone: StatusTone }> = {
  syncing: { label: "Syncing", tone: "warning" },
  stalled: { label: "Sync stalled", tone: "error" },
  error: { label: "Sync failed", tone: "error" },
  never: { label: "Never synced", tone: "neutral" },
  synced: { label: "Synced", tone: "success" },
  uploads: { label: "Uploads", tone: "neutral" },
};

/**
 * True when a sync has really finished at least once.
 * The Slack and Linear connect step stamps `lastSyncedAt` and "synced" on the new
 * row without running a sync, so a stamp within seconds of creation with nothing
 * indexed is not a completed sync.
 */
export function hasCompletedSync(s: Source) {
  if (!s.lastSyncedAt) return false;
  if ((s.type === "slack" || s.type === "linear") && s.itemsIndexed === 0) {
    const gap = Math.abs(new Date(s.lastSyncedAt).getTime() - new Date(s.createdAt).getTime());
    if (!Number.isNaN(gap) && gap < 5000) return false;
  }
  return true;
}

export function displayStatus(s: Source): DisplayStatus {
  if (s.type === "manual_upload") return "uploads";
  if (s.status === "syncing") {
    const since = s.updatedAt ? Date.now() - new Date(s.updatedAt).getTime() : 0;
    return since > STALE_SYNC_MS ? "stalled" : "syncing";
  }
  if (s.status === "error") return "error";
  return hasCompletedSync(s) ? "synced" : "never";
}

/** Readable name for a source type, e.g. "manual_upload" becomes "Manual upload". */
export function sourceTypeLabel(type: string) {
  const known: Record<string, string> = {
    google_drive: "Google Drive",
    gmail: "Gmail",
    github: "GitHub",
    slack: "Slack",
    notion: "Notion",
    linear: "Linear",
    manual_upload: "Manual upload",
  };
  if (known[type]) return known[type];
  const t = type.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Account shown under the source name: the connected email or login, else the tool name. */
export function sourceAccount(s: Source) {
  const c = s.config ?? {};
  const v = c.email ?? c.ownerEmail ?? c.login;
  return typeof v === "string" && v ? v : sourceTypeLabel(s.type);
}

export function formatCount(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`;
}

export function formatRelative(iso: string | null) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return "—";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function formatDateTime(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Who can get answers from a source. Stored as config.permissions.
 * "everyone" is shared with the whole workspace; anything else (unset or "admins")
 * is restricted: /api/ask and /api/search then allow only the owner, admins and
 * roles holding sources:read (see lib/source-access.ts).
 */
export type Visibility = "everyone" | "admins";

export function visibilityOf(s: Pick<Source, "config">): Visibility {
  return s.config?.permissions === "everyone" ? "everyone" : "admins";
}

export const VISIBILITY: Record<Visibility, { label: string; title: string; description: string }> = {
  everyone: {
    label: "Everyone",
    title: "Everyone in the workspace",
    description: "Every member of this workspace can get answers from this source in Ask Corely and search.",
  },
  admins: {
    label: "Restricted",
    title: "Restricted",
    description:
      "Only the person who connected it, workspace admins and members whose role has the “View sources” permission.",
  },
};

import { resolveSourceVisibility } from "@/lib/source-visibility";
import type { StatusTone } from "@/components/ui/status-badge";
import { CONNECTOR_TYPES, providerDisplayName } from "./catalog";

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
  /** Who can read it (resolved by the server: lib/source-visibility.ts). */
  visibility?: Visibility;
  /** Role ids it is shared with when visibility is "roles". */
  sharedRoleIds?: string[];
  ownerName?: string | null;
  isOwner?: boolean;
  /** The caller may read its documents (false: listed only so a sources:manage admin can administer it). */
  canRead?: boolean;
  /** The caller may sync it, change its scope, add or delete documents, disconnect it. */
  canManage?: boolean;
  /** The caller may change who can see it. */
  canChangeVisibility?: boolean;
  /** Scheduled syncs on or off, how often, and when the next one is due (GET /status). */
  scheduleEnabled?: boolean;
  syncIntervalMinutes?: number;
  nextSyncAt?: string | null;
}

/**
 * Source types that have a sync connector (see app/api/sources/[sourceId]/sync): every connectable
 * tool in the catalog. Derived, so a new connector can't be left out (catalog.test.ts checks it
 * against lib/jobs/connectors.ts).
 */
export const SYNCABLE_TYPES: readonly string[] = CONNECTOR_TYPES;

export function isSyncable(type: string) {
  return SYNCABLE_TYPES.includes(type);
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
  if (type === "manual_upload") return "Manual upload";
  const known = providerDisplayName(type);
  if (known) return known;
  const t = type.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Account shown under the source name: the connected email or login, else the tool name. */
export function sourceAccount(s: Source) {
  const c = s.config ?? {};
  const v = c.email ?? c.ownerEmail ?? c.login;
  return typeof v === "string" && v ? v : sourceTypeLabel(s.type);
}

/**
 * True when Noviant stopped learning memories from this source (Source.config.memoryExtraction = "off",
 * the key lib/memory/admin.ts setExtraction writes). Search and answers still use it.
 */
export function isLearningPaused(s: Pick<Source, "config">): boolean {
  return s.config?.memoryExtraction === "off";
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
 * Who can get answers from a source (config.permissions, resolved by the server):
 *   everyone  every member of the workspace
 *   roles     members whose role is in sharedRoleIds
 *   private   only the person who connected it
 * Roles holding the opt-in "Read all sources" permission read every source.
 * Inside a source, documents that are restricted in their tool are further limited to the
 * people they are shared with there (CON-02).
 */
export type Visibility = "everyone" | "roles" | "private";

export function visibilityOf(s: Pick<Source, "config" | "type" | "visibility">): Visibility {
  return s.visibility ?? resolveSourceVisibility({ type: s.type, config: s.config });
}

export const VISIBILITY: Record<Visibility, { label: string; title: string; description: string }> = {
  everyone: {
    label: "Everyone",
    title: "Everyone in the workspace",
    description: "Every member of this workspace can get answers from this source in Ask Noviant and search.",
  },
  roles: {
    label: "Some roles",
    title: "Members with chosen roles",
    description: "Only the person who connected it and members whose role you pick below.",
  },
  private: {
    label: "Only owner",
    title: "Only the person who connected it",
    description: "Nobody else gets answers from it, except roles an admin gave “Read all sources”.",
  },
};

/** Short label for the card badge, e.g. "Some roles (2)". */
export function visibilityLabel(s: Pick<Source, "config" | "type" | "visibility" | "sharedRoleIds">): string {
  const v = visibilityOf(s);
  if (v === "roles") {
    const n = s.sharedRoleIds?.length ?? 0;
    return n === 1 ? "1 role" : `${n} roles`;
  }
  return VISIBILITY[v].label;
}

/** How a document's access is shown in the documents dialog. */
export interface DocumentAccess {
  mode: "source" | "public" | "restricted";
  principals: number;
}

export function documentAccessLabel(access: DocumentAccess | undefined): { label: string; restricted: boolean } {
  if (!access || access.mode !== "restricted") return { label: "Everyone who can see the source", restricted: false };
  const n = access.principals;
  return {
    label: n === 0 ? "Restricted: only the owner" : `Restricted: ${n} ${n === 1 ? "person or group" : "people/groups"}`,
    restricted: true,
  };
}

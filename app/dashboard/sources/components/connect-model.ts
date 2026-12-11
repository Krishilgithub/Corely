/**
 * Data and status rules for "Add a source". GET /api/sources/policy returns the workspace connector
 * policy and what the caller may do; this file turns that, the catalog and the caller's sources
 * into one status per connector. Pure, so it is unit tested (connect-model.test.ts).
 */
import type { StatusTone } from "@/components/ui/status-badge";
import {
  effectiveRule,
  type ConnectBlock,
  type ConnectorPolicy,
  type ConnectorRequest,
  type EffectiveRule,
} from "@/lib/connector-policy";
import { intervalLabel } from "@/lib/source-schedule";
import type { Source } from "./source-utils";

export interface ConnectorHealth {
  sources: number;
  errors: number;
  items: number;
  lastSyncedAt: string | null;
  owners: string[];
}

export interface PolicyData {
  /** The caller: their own requests set the "Requested" status (admins receive everyone's). */
  userId?: string;
  canManage: boolean;
  /** A demo workspace: connectors add sample data at once, with no sign-in (lib/demo). */
  demo?: boolean;
  policy: ConnectorPolicy;
  setUp: Record<string, boolean>;
  blocks: Record<string, ConnectBlock | null>;
  actions: Record<string, string[]>;
  usage: { sources: number; limit: number | null; plan: string };
  requests: ConnectorRequest[];
  health: Record<string, ConnectorHealth> | null;
  roles: { id: string; name: string }[] | null;
  /** Teams, for admins choosing which teams may connect a tool. */
  teams?: { id: string; name: string }[];
}

export type RowStatusKind =
  | "connected"
  | "attention"
  | "available"
  | "not_set_up"
  | "off"
  | "admins_only"
  | "role"
  | "no_permission"
  | "requested";

export interface RowStatus {
  kind: RowStatusKind;
  label: string | null;
  tone: StatusTone;
  /** Connected sources of this type the caller can see. */
  count: number;
  /** The caller can start the sign-in now. */
  canConnect: boolean;
}

/** The status shown on a connector's row and in its detail pane. */
export function rowStatus(type: string, sources: Source[], data: PolicyData | null, myRequests: ConnectorRequest[] = []): RowStatus {
  const mine = sources.filter((s) => s.type === type);
  const count = mine.length;
  const errors = mine.filter((s) => s.status === "error").length;
  const block = data?.blocks[type] ?? null;
  const setUp = data ? data.setUp[type] !== false : true;

  if (data && !setUp) return { kind: "not_set_up", label: "Not set up", tone: "neutral", count, canConnect: false };
  if (block) {
    if (myRequests.some((r) => r.type === type && r.kind === "connect")) {
      return { kind: "requested", label: "Requested", tone: "info", count, canConnect: false };
    }
    const label = block === "off" ? "Off" : block === "admins_only" ? "Admins only" : block === "role" ? "Not for your role or team" : "Ask an admin";
    const kind: RowStatusKind = block === "off" ? "off" : block === "admins_only" ? "admins_only" : block === "role" ? "role" : "no_permission";
    return { kind, label, tone: "neutral", count, canConnect: false };
  }
  if (errors > 0) return { kind: "attention", label: errors > 1 ? `${errors} need attention` : "Needs attention", tone: "warning", count, canConnect: true };
  if (count > 0) return { kind: "connected", label: count > 1 ? `${count} connected` : "Connected", tone: "success", count, canConnect: true };
  return { kind: "available", label: null, tone: "neutral", count, canConnect: true };
}

/** "Who sees it" for a connector, from the admin's default or the tool's own rules. */
export function audienceText(rule: EffectiveRule, roles: { id: string; name: string }[] | null, fallback: string): string {
  if (!rule.defaultVisibility) return fallback;
  const lock = rule.lockVisibility ? " Members can't share it wider." : "";
  if (rule.defaultVisibility === "everyone") return `Everyone in the workspace (set by an admin).${lock}`;
  if (rule.defaultVisibility === "private") return `Only the person who connects it (set by an admin).${lock}`;
  const names = rule.defaultRoleIds.map((id) => roles?.find((r) => r.id === id)?.name).filter(Boolean);
  return `${names.length ? names.join(", ") : "Chosen roles"} (set by an admin).${lock}`;
}

/** The sync line in the detail pane. */
export function syncText(rule: EffectiveRule): string {
  const every = intervalLabel(rule.defaultIntervalMinutes ?? 60).toLowerCase();
  const limit = rule.minIntervalMinutes ? ` At most ${intervalLabel(rule.minIntervalMinutes).toLowerCase()}.` : "";
  return `Syncs ${every} by default.${limit} You choose what to index before the first sync starts.`;
}

export function ruleFor(data: PolicyData | null, type: string): EffectiveRule {
  return effectiveRule(data?.policy ?? { defaultAvailability: "on", connectors: {} }, type);
}

/** Tool requests ("other") grouped by the name people typed, most asked first. */
export function toolRequestTally(requests: ConnectorRequest[]): { name: string; count: number; ids: string[]; people: string[] }[] {
  const groups = new Map<string, { name: string; count: number; ids: string[]; people: string[] }>();
  for (const r of requests) {
    if (r.kind !== "notify") continue;
    const name = (r.type === "other" ? r.note : r.type) || "A tool";
    const key = name.trim().toLowerCase();
    const g = groups.get(key) ?? { name: name.trim(), count: 0, ids: [], people: [] };
    g.count += 1;
    g.ids.push(r.id);
    if (!g.people.includes(r.userName)) g.people.push(r.userName);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Plan meter for the footer. */
export function meterText(usage: PolicyData["usage"]): { text: string; full: boolean; ratio: number | null } {
  if (usage.limit === null) return { text: `${usage.sources} connected · no source limit on ${usage.plan}`, full: false, ratio: null };
  const full = usage.sources >= usage.limit;
  return {
    text: full ? `${usage.sources} of ${usage.limit} sources used on ${usage.plan}. Upgrade to add more.` : `${usage.sources} of ${usage.limit} sources on ${usage.plan}`,
    full,
    ratio: Math.min(1, usage.sources / Math.max(1, usage.limit)),
  };
}

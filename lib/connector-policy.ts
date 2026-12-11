/**
 * Workspace connector policy: how admins govern every connector in "Add a source".
 *
 * Stored in `workspace.settings.connectorPolicy` (no table of its own, like bots and retention).
 * Pure functions with no database access, so the browser (the Add a source pop-up) and the server
 * (connect routes, indexing, the config API, automations) share one rule. Server reads and writes
 * live in lib/connector-policy-server.ts.
 *
 * Per connector type an admin chooses:
 *   availability       on | admins (only people with sources:manage connect it) | off (nobody
 *                      connects it, and sources of that type stop syncing; their data stays)
 *   connectRoleIds     roles allowed to connect it (empty = anyone with sources:write)
 *   connectTeamIds     teams whose members may connect it; with roles, either one is enough
 *   defaultVisibility  who sees a new source of this type: everyone | roles | private
 *   lockVisibility     members can't share it wider than the default (sources:manage can)
 *   default/min interval  default sync schedule and the fastest one allowed
 *   exclude            content rules applied before a document is stored
 *   actions            what automations and Ask Corely may do in the tool:
 *                      allowed (each workflow's own approval settings) | approval (every action
 *                      waits for approval) | read_only (no actions)
 *
 * Nothing stored means today's behaviour: every connector on, the tool's own visibility rules,
 * hourly syncs and actions allowed.
 */

import type { SourceVisibility } from "./source-visibility";

export type ConnectorAvailability = "on" | "admins" | "off";
export type ConnectorActionMode = "allowed" | "approval" | "read_only";

export const AVAILABILITIES: readonly ConnectorAvailability[] = ["on", "admins", "off"];
export const ACTION_MODES: readonly ConnectorActionMode[] = ["allowed", "approval", "read_only"];

export interface ExcludeRules {
  /** Skip documents whose title or path contains any of these words (case-insensitive). */
  keywords: string[];
  /** Skip channels, folders, repositories, projects or spaces whose name contains any of these. */
  locations: string[];
  /** Skip items last changed more than this many months ago (null = no age limit). */
  olderThanMonths: number | null;
  /** Skip these file types, by extension ("xlsx", "pdf"). */
  fileTypes: string[];
}

export const EMPTY_EXCLUDE: ExcludeRules = { keywords: [], locations: [], olderThanMonths: null, fileTypes: [] };

export interface ConnectorRule {
  availability?: ConnectorAvailability;
  connectRoleIds?: string[];
  connectTeamIds?: string[];
  defaultVisibility?: SourceVisibility;
  defaultRoleIds?: string[];
  lockVisibility?: boolean;
  defaultIntervalMinutes?: number;
  minIntervalMinutes?: number;
  exclude?: ExcludeRules;
  actions?: ConnectorActionMode;
}

export interface ConnectorPolicy {
  /** Availability of a connector the admin hasn't configured, including new ones. */
  defaultAvailability: ConnectorAvailability;
  connectors: Record<string, ConnectorRule>;
}

export const DEFAULT_POLICY: ConnectorPolicy = { defaultAvailability: "on", connectors: {} };

/** A rule with every field resolved. */
export interface EffectiveRule {
  availability: ConnectorAvailability;
  connectRoleIds: string[];
  connectTeamIds: string[];
  defaultVisibility: SourceVisibility | null;
  defaultRoleIds: string[];
  lockVisibility: boolean;
  defaultIntervalMinutes: number | null;
  minIntervalMinutes: number | null;
  exclude: ExcludeRules;
  actions: ConnectorActionMode;
  /** True when the admin saved anything for this connector. */
  configured: boolean;
}

/** A member's request to an admin: connect a tool they can't, or hear when a planned one lands. */
export interface ConnectorRequest {
  id: string;
  type: string;
  kind: "connect" | "notify";
  userId: string;
  userName: string;
  roleId: string | null;
  note: string | null;
  at: string;
}

/** Most requests kept; the oldest drop off. */
export const MAX_REQUESTS = 200;

// ── Reading stored JSON ─────────────────────────────────────────────────────

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function strings(v: unknown, max = 50, maxLen = 120): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const t = x.trim().slice(0, maxLen);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

function oneOf<T extends string>(v: unknown, list: readonly T[]): T | undefined {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;
}

function positiveInt(v: unknown, max: number): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && v > 0 && v <= max ? v : undefined;
}

export function readExclude(v: unknown): ExcludeRules {
  const o = obj(v);
  return {
    keywords: strings(o.keywords),
    locations: strings(o.locations),
    olderThanMonths: positiveInt(o.olderThanMonths, 240) ?? null,
    fileTypes: strings(o.fileTypes, 30, 12).map((t) => t.replace(/^\./, "").toLowerCase()),
  };
}

export function hasExcludeRules(r: ExcludeRules | null | undefined): boolean {
  return !!r && (r.keywords.length > 0 || r.locations.length > 0 || r.olderThanMonths !== null || r.fileTypes.length > 0);
}

function readRule(v: unknown): ConnectorRule {
  const o = obj(v);
  const rule: ConnectorRule = {};
  const availability = oneOf(o.availability, AVAILABILITIES);
  if (availability) rule.availability = availability;
  const connectRoleIds = strings(o.connectRoleIds, 50, 64);
  if (connectRoleIds.length) rule.connectRoleIds = connectRoleIds;
  const connectTeamIds = strings(o.connectTeamIds, 50, 64);
  if (connectTeamIds.length) rule.connectTeamIds = connectTeamIds;
  const vis = oneOf(o.defaultVisibility, ["everyone", "roles", "private"] as const);
  if (vis) rule.defaultVisibility = vis;
  const defaultRoleIds = strings(o.defaultRoleIds, 50, 64);
  if (defaultRoleIds.length) rule.defaultRoleIds = defaultRoleIds;
  if (o.lockVisibility === true) rule.lockVisibility = true;
  const def = positiveInt(o.defaultIntervalMinutes, 10080);
  if (def) rule.defaultIntervalMinutes = def;
  const min = positiveInt(o.minIntervalMinutes, 10080);
  if (min) rule.minIntervalMinutes = min;
  const exclude = readExclude(o.exclude);
  if (hasExcludeRules(exclude)) rule.exclude = exclude;
  const actions = oneOf(o.actions, ACTION_MODES);
  if (actions) rule.actions = actions;
  return rule;
}

/** The policy stored in workspace.settings, with anything malformed dropped. */
export function readConnectorPolicy(workspaceSettings: unknown): ConnectorPolicy {
  const raw = obj(obj(workspaceSettings).connectorPolicy);
  const connectors: Record<string, ConnectorRule> = {};
  for (const [type, rule] of Object.entries(obj(raw.connectors))) {
    if (!/^[a-z0-9_]{1,40}$/.test(type)) continue;
    const r = readRule(rule);
    if (Object.keys(r).length) connectors[type] = r;
  }
  return { defaultAvailability: oneOf(raw.defaultAvailability, AVAILABILITIES) ?? "on", connectors };
}

/** workspace.settings with `connectorPolicy` replaced (other keys kept). */
export function withConnectorPolicy(workspaceSettings: unknown, next: ConnectorPolicy): Record<string, unknown> {
  return { ...obj(workspaceSettings), connectorPolicy: next };
}

export function readConnectorRequests(workspaceSettings: unknown): ConnectorRequest[] {
  const raw = obj(workspaceSettings).connectorRequests;
  if (!Array.isArray(raw)) return [];
  const out: ConnectorRequest[] = [];
  for (const r of raw) {
    const o = obj(r);
    const kind = oneOf(o.kind, ["connect", "notify"] as const);
    if (typeof o.id !== "string" || typeof o.type !== "string" || typeof o.userId !== "string" || !kind) continue;
    out.push({
      id: o.id,
      type: o.type,
      kind,
      userId: o.userId,
      userName: typeof o.userName === "string" ? o.userName : "A member",
      roleId: typeof o.roleId === "string" ? o.roleId : null,
      note: typeof o.note === "string" ? o.note.slice(0, 300) : null,
      at: typeof o.at === "string" ? o.at : new Date(0).toISOString(),
    });
  }
  return out.slice(-MAX_REQUESTS);
}

export function withConnectorRequests(workspaceSettings: unknown, next: ConnectorRequest[]): Record<string, unknown> {
  return { ...obj(workspaceSettings), connectorRequests: next.slice(-MAX_REQUESTS) };
}

// ── Resolving and checking ──────────────────────────────────────────────────

export function effectiveRule(policy: ConnectorPolicy, type: string): EffectiveRule {
  const rule = policy.connectors[type] ?? {};
  return {
    availability: rule.availability ?? policy.defaultAvailability,
    connectRoleIds: rule.connectRoleIds ?? [],
    connectTeamIds: rule.connectTeamIds ?? [],
    defaultVisibility: rule.defaultVisibility ?? null,
    defaultRoleIds: rule.defaultRoleIds ?? [],
    lockVisibility: rule.lockVisibility === true && !!rule.defaultVisibility,
    defaultIntervalMinutes: rule.defaultIntervalMinutes ?? null,
    minIntervalMinutes: rule.minIntervalMinutes ?? null,
    exclude: rule.exclude ?? EMPTY_EXCLUDE,
    actions: rule.actions ?? "allowed",
    configured: Object.keys(rule).length > 0,
  };
}

export interface PolicyActor {
  roleId: string | null;
  permissions: unknown;
  /** Teams the person belongs to; only needed where a rule names teams. */
  teamIds?: string[];
}

function holds(permissions: unknown, p: string) {
  return Array.isArray(permissions) && permissions.includes(p);
}

export function isSourceAdmin(actor: PolicyActor): boolean {
  return holds(actor.permissions, "sources:manage");
}

export type ConnectBlock = "off" | "admins_only" | "role" | "no_permission";

/** Why this person may not connect the connector, or null when they may. */
export function connectBlock(rule: EffectiveRule, actor: PolicyActor): ConnectBlock | null {
  if (!holds(actor.permissions, "sources:write") && !isSourceAdmin(actor)) return "no_permission";
  if (rule.availability === "off") return "off";
  if (isSourceAdmin(actor)) return null;
  if (rule.availability === "admins") return "admins_only";
  // Roles and teams narrow who may connect; belonging to either list is enough.
  if (rule.connectRoleIds.length > 0 || rule.connectTeamIds.length > 0) {
    const byRole = !!actor.roleId && rule.connectRoleIds.includes(actor.roleId);
    const byTeam = (actor.teamIds ?? []).some((id) => rule.connectTeamIds.includes(id));
    if (!byRole && !byTeam) return "role";
  }
  return null;
}

export const CONNECT_BLOCK_TEXT: Record<ConnectBlock, string> = {
  off: "An admin turned this connector off for the workspace.",
  admins_only: "Only admins can connect this tool in your workspace.",
  role: "Your role and teams can't connect this tool. An admin chose who can.",
  no_permission: "Connecting tools needs the sources permission. Ask an admin.",
};

const WIDTH: Record<SourceVisibility, number> = { private: 0, roles: 1, everyone: 2 };

/**
 * Is this visibility allowed for a source of the rule's connector? With a lock, members can't share
 * wider than the admin's default: "roles" must stay inside the default roles. Admins aren't bound.
 */
export function visibilityAllowed(
  rule: EffectiveRule,
  actor: PolicyActor,
  next: SourceVisibility,
  nextRoleIds: string[]
): boolean {
  if (!rule.lockVisibility || !rule.defaultVisibility || isSourceAdmin(actor)) return true;
  if (WIDTH[next] < WIDTH[rule.defaultVisibility]) return true;
  if (WIDTH[next] > WIDTH[rule.defaultVisibility]) return false;
  if (next !== "roles") return true;
  return nextRoleIds.every((id) => rule.defaultRoleIds.includes(id));
}

/** Is this sync interval allowed (not faster than the admin's limit)? */
export function intervalAllowed(rule: EffectiveRule, minutes: number): boolean {
  return rule.minIntervalMinutes === null || minutes >= rule.minIntervalMinutes;
}

// ── Exclusion rules ─────────────────────────────────────────────────────────

/** What a document looks like to the exclusion rules. */
export interface ExcludeCandidate {
  title: string;
  url?: string | null;
  fileType?: string | null;
  sourceUpdatedAt?: Date | null;
  metadata?: Record<string, unknown> | null;
}

/** Both rule sets together: the admin's for the connector and the source's own. */
export function mergeExclude(a: ExcludeRules, b: ExcludeRules): ExcludeRules {
  const ages = [a.olderThanMonths, b.olderThanMonths].filter((n): n is number => n !== null);
  return {
    keywords: [...new Set([...a.keywords, ...b.keywords])],
    locations: [...new Set([...a.locations, ...b.locations])],
    olderThanMonths: ages.length ? Math.min(...ages) : null,
    fileTypes: [...new Set([...a.fileTypes, ...b.fileTypes])],
  };
}

/** Metadata keys that name where a document lives (channel, folder, repo, project, space, path). */
const LOCATION_KEY = /(channel|folder|repo|project|space|path|team|site|board|list|mailbox|label|parent)/i;

function locationStrings(metadata: Record<string, unknown> | null | undefined, depth = 0): string[] {
  if (!metadata || depth > 2) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(metadata)) {
    // lib/document-scope.ts: metadata.scopes = [{ type: "channel", id, name }, …]
    if (k === "scopes" && Array.isArray(v)) {
      for (const s of v) {
        const so = obj(s);
        if (typeof so.name === "string") out.push(so.name);
        if (typeof so.id === "string") out.push(so.id);
      }
      continue;
    }
    if (typeof v === "string" && LOCATION_KEY.test(k)) out.push(v);
    else if (Array.isArray(v) && LOCATION_KEY.test(k)) out.push(...v.filter((x): x is string => typeof x === "string"));
    else if (v && typeof v === "object" && !Array.isArray(v)) out.push(...locationStrings(v as Record<string, unknown>, depth + 1));
    else if (Array.isArray(v)) {
      for (const x of v) if (x && typeof x === "object") out.push(...locationStrings(x as Record<string, unknown>, depth + 1));
    }
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/^[#@/]+/, "").trim();

function extensionOf(c: ExcludeCandidate): string | null {
  const fromType = c.fileType?.toLowerCase().replace(/^\./, "");
  if (fromType && /^[a-z0-9]{1,8}$/.test(fromType)) return fromType;
  const m = /\.([a-z0-9]{1,8})$/i.exec(c.title.trim());
  return m ? m[1].toLowerCase() : null;
}

/** The rule that leaves this document out, in words, or null when it's kept. */
export function exclusionReason(c: ExcludeCandidate, rules: ExcludeRules, now = Date.now()): string | null {
  if (!hasExcludeRules(rules)) return null;
  const title = c.title.toLowerCase();
  const url = (c.url ?? "").toLowerCase();
  const kw = rules.keywords.find((k) => {
    const n = norm(k);
    return n && (title.includes(n) || url.includes(n));
  });
  if (kw) return `matches the word "${kw}"`;

  if (rules.locations.length) {
    const places = locationStrings(c.metadata).map(norm);
    const loc = rules.locations.find((l) => {
      const n = norm(l);
      return n && places.some((p) => p === n || p.includes(n));
    });
    if (loc) return `is in "${loc}"`;
  }

  if (rules.olderThanMonths !== null && c.sourceUpdatedAt) {
    const cutoff = now - rules.olderThanMonths * 30.44 * 24 * 3600_000;
    if (c.sourceUpdatedAt.getTime() < cutoff) return `is older than ${rules.olderThanMonths} months`;
  }

  if (rules.fileTypes.length) {
    const ext = extensionOf(c);
    if (ext && rules.fileTypes.includes(ext)) return `is a .${ext} file`;
  }
  return null;
}

// ── Automations ─────────────────────────────────────────────────────────────

/** Action providers (lib/actions/providers) and the connector each one acts in. */
export const ACTION_PROVIDER_SOURCE_TYPE: Record<string, string> = {
  slack: "slack",
  linear: "linear",
  jira: "jira",
  confluence: "confluence",
  hubspot: "hubspot",
  salesforce: "salesforce",
  outlook: "microsoft_outlook",
  teams: "microsoft_teams",
  whatsapp: "whatsapp",
  zendesk: "zendesk",
  intercom: "intercom",
  asana: "asana",
};

export const ACTION_MODE_TEXT: Record<ConnectorActionMode, { label: string; description: string }> = {
  allowed: { label: "Allowed", description: "Automations act here, following each workflow's own approval steps." },
  approval: { label: "Always ask first", description: "Every action in this tool waits for someone to approve it." },
  read_only: { label: "Read only", description: "Corely only reads this tool. Automations and Ask Corely can't act in it." },
};

export const AVAILABILITY_TEXT: Record<ConnectorAvailability, { label: string; description: string }> = {
  on: { label: "On", description: "Anyone who can connect sources can add it." },
  admins: { label: "Admins only", description: "Only people who manage sources can connect it." },
  off: { label: "Off", description: "Nobody can connect it. Existing sources pause syncing and keep their data." },
};

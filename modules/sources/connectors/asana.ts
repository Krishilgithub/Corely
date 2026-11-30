/**
 * Asana connector (CON-19, with CON-02 ACLs, CON-05/06 incremental + deletions, CON-10 token refresh).
 *
 * Indexes, for every workspace the connecting person belongs to (or `config.asanaWorkspaceGids`):
 *  - projects (name, description, owner, team, due date, current status) → `asana-project-<gid>`
 *  - project status updates → `asana-project-<projectGid>-status-<gid>`
 *  - tasks in those projects (name, notes, assignee, due, section, custom fields, tags, completion,
 *    subtasks and every comment) → `asana-task-<gid>`. Subtasks are part of their parent's text.
 *  - the person's own tasks that are in no project (My Tasks), found with `modified_since`.
 *
 * Sync model (Source.syncCursor, see AsanaCursor), per project:
 *  - The Events API (GET /events?resource=<project>&sync=<token>) says which tasks/stories changed since
 *    the last run; only those are fetched again. The first call answers 412 with a fresh sync token.
 *  - A 412 later means the token expired (Asana keeps ~24 h of events): the project is re-listed with
 *    `modified_since` = its last good sync, and its task ids are compared with ours to find deletions.
 *    The token is always taken BEFORE a listing, so nothing changed during the listing is missed.
 *  - Once a day every project is re-listed that way (reconcile), which also catches missed deletions.
 *  - Deletions: `deleted` events remove the task at once; a task that is gone (404/403) or no longer in
 *    any indexed project is removed when fetched; projects that disappear take their documents along.
 *  - Runs stop at their time budget with the cursor saved and continue a minute later.
 *
 * Access (AccessPrincipal, see learning/44-asana-dropbox-box.md):
 *  - public_to_workspace project → `source`
 *  - private_to_team project → `restricted` to project members + team members
 *  - private project → `restricted` to project members
 *  - a task in several projects: `source` if any of them is, else the union of their members
 *  - a task in no project → `restricted` to its assignee and followers
 *  Members are `external_user` (provider "asana", user gid) plus their email.
 *
 * Webhooks (asana-webhooks.ts) send hinted syncs and delete tasks at once.
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import {
  upsertDocument,
  deleteDocuments,
  applyDocumentAccess,
  type AccessPrincipal,
  type DocumentAccessInput,
} from "@/modules/sources/pipeline";
import {
  ASANA_OAUTH,
  OutOfTime,
  ProviderHttpError,
  providerClientForSource,
  mergeSourceConfig,
  readJson,
  syncDeadline,
  type OAuthDeps,
  type ProviderClient,
} from "./asana-dropbox-box-oauth";
import { recordExternalIdentity } from "./asana-dropbox-box-connect";

export const ASANA_PROVIDER = "asana";
export const ASANA_API = "https://app.asana.com/api/1.0";
const RECONCILE_EVERY_MS = 24 * 3600_000;
/** Look back a little before the last good sync when listing with modified_since (clock skew). */
const MODIFIED_SINCE_MARGIN_MS = 5 * 60_000;

// ── External ids ─────────────────────────────────────────────────────────────

export const asanaTaskId = (gid: string) => `asana-task-${gid}`;
export const asanaProjectId = (gid: string) => `asana-project-${gid}`;
export const asanaStatusId = (projectGid: string, gid: string) => `asana-project-${projectGid}-status-${gid}`;
const statusPrefix = (projectGid: string) => `asana-project-${projectGid}-status-`;

// ── API types ────────────────────────────────────────────────────────────────

export interface AsanaUserRef {
  gid: string;
  name?: string | null;
  email?: string | null;
}
interface Named {
  gid: string;
  name?: string | null;
}
export interface AsanaProject {
  gid: string;
  name: string;
  archived?: boolean;
  privacy_setting?: "public_to_workspace" | "private_to_team" | "private" | string | null;
  public?: boolean | null;
  permalink_url?: string | null;
  modified_at?: string | null;
  notes?: string | null;
  due_on?: string | null;
  owner?: Named | null;
  team?: Named | null;
  members?: AsanaUserRef[] | null;
  current_status_update?: { title?: string | null; status_type?: string | null } | null;
  workspace?: Named | null;
}
export interface AsanaTask {
  gid: string;
  name: string;
  notes?: string | null;
  completed?: boolean;
  completed_at?: string | null;
  due_on?: string | null;
  due_at?: string | null;
  start_on?: string | null;
  created_at?: string | null;
  modified_at: string;
  permalink_url?: string | null;
  resource_subtype?: string | null;
  assignee?: AsanaUserRef | null;
  created_by?: Named | null;
  followers?: AsanaUserRef[] | null;
  memberships?: Array<{ project?: Named | null; section?: Named | null }> | null;
  custom_fields?: Array<{ gid?: string; name?: string | null; display_value?: string | null }> | null;
  tags?: Named[] | null;
  parent?: Named | null;
  num_subtasks?: number | null;
  workspace?: Named | null;
}
export interface AsanaStory {
  gid: string;
  created_at: string;
  created_by?: Named | null;
  text?: string | null;
  type?: string | null;
  resource_subtype?: string | null;
}
export interface AsanaSubtask {
  gid: string;
  name: string;
  completed?: boolean;
  due_on?: string | null;
  assignee?: Named | null;
}
export interface AsanaStatusUpdate {
  gid: string;
  title?: string | null;
  text?: string | null;
  status_type?: string | null;
  created_at?: string | null;
  modified_at?: string | null;
  created_by?: Named | null;
}
export interface AsanaEvent {
  action?: string;
  resource?: { gid?: string; resource_type?: string; resource_subtype?: string } | null;
  parent?: { gid?: string; resource_type?: string } | null;
  created_at?: string;
}

const USER_FIELDS = "gid,name,email";
const PROJECT_FIELDS = [
  "name", "archived", "privacy_setting", "public", "permalink_url", "modified_at", "notes", "due_on",
  "owner.name", "team.name", "members.gid", "members.email", "members.name",
  "current_status_update.title", "current_status_update.status_type", "workspace.name",
].join(",");
export const TASK_FIELDS = [
  "name", "notes", "completed", "completed_at", "due_on", "due_at", "start_on", "created_at", "modified_at",
  "permalink_url", "resource_subtype", "assignee.name", "assignee.email", "created_by.name",
  "followers.email", "followers.name", "memberships.project.name", "memberships.section.name",
  "custom_fields.name", "custom_fields.display_value", "tags.name", "parent.name", "num_subtasks", "workspace.name",
].join(",");
const STORY_FIELDS = "created_at,created_by.name,text,type,resource_subtype";
const SUBTASK_FIELDS = "name,completed,due_on,assignee.name";
const STATUS_FIELDS = "title,text,status_type,created_at,modified_at,created_by.name";

export function asanaUrl(path: string, params: Record<string, string | number | null | undefined> = {}): string {
  const u = new URL(`${ASANA_API}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
}

interface Page<T> {
  data: T[];
  next_page?: { offset?: string | null } | null;
}

/** Every page of a list endpoint (limit 100, offset tokens). */
export async function asanaAll<T>(client: ProviderClient, path: string, params: Record<string, string | number | null | undefined>, check?: () => void): Promise<T[]> {
  const out: T[] = [];
  let offset: string | null = null;
  for (;;) {
    check?.();
    const page: Page<T> = await client.json<Page<T>>(asanaUrl(path, { ...params, limit: 100, offset }));
    out.push(...(page.data ?? []));
    offset = page.next_page?.offset ?? null;
    if (!offset) return out;
  }
}

// ── Text ─────────────────────────────────────────────────────────────────────

const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : "");

export function asanaTaskText(task: AsanaTask, stories: AsanaStory[], subtasks: AsanaSubtask[]): string {
  const projects = (task.memberships ?? [])
    .filter(m => m.project?.name)
    .map(m => `${m.project!.name}${m.section?.name ? ` (section: ${m.section.name})` : ""}`);
  const fields = (task.custom_fields ?? []).filter(f => f.name && f.display_value).map(f => `- ${f.name}: ${f.display_value}`);
  const tags = (task.tags ?? []).map(t => t.name).filter(Boolean).join(", ");
  const due = task.due_at ?? task.due_on;
  const comments = stories
    .filter(s => (s.type === "comment" || s.resource_subtype === "comment_added") && s.text?.trim())
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map(s => `[${day(s.created_at)}] ${s.created_by?.name ?? "Unknown"}: ${s.text!.trim()}`);
  const subtaskLines = subtasks.map(
    s => `- [${s.completed ? "x" : " "}] ${s.name}${s.assignee?.name ? ` (${s.assignee.name})` : ""}${s.due_on ? `, due ${s.due_on}` : ""}`
  );
  return [
    `Task: ${task.name}`,
    `Status: ${task.completed ? `Completed${task.completed_at ? ` on ${day(task.completed_at)}` : ""}` : "Open"}`,
    task.resource_subtype === "milestone" ? "Type: Milestone" : task.resource_subtype === "approval" ? "Type: Approval" : null,
    `Assignee: ${task.assignee?.name ?? "Unassigned"}`,
    task.created_by?.name ? `Created by: ${task.created_by.name}` : null,
    task.start_on ? `Starts: ${task.start_on}` : null,
    due ? `Due: ${due}` : null,
    projects.length ? `Projects: ${projects.join("; ")}` : null,
    task.parent?.name ? `Parent task: ${task.parent.name}` : null,
    tags ? `Tags: ${tags}` : null,
    fields.length ? `Custom fields:\n${fields.join("\n")}` : null,
    "",
    "Description:",
    task.notes?.trim() || "No description provided.",
    subtaskLines.length ? `\nSubtasks (${subtaskLines.length}):\n${subtaskLines.join("\n")}` : null,
    "",
    comments.length ? `Comments (${comments.length}):\n${comments.join("\n")}` : "Comments: None",
  ]
    .filter(l => l !== null)
    .join("\n");
}

export function asanaProjectText(p: AsanaProject): string {
  return [
    `Project: ${p.name}`,
    p.archived ? "Archived: yes" : null,
    p.team?.name ? `Team: ${p.team.name}` : null,
    p.owner?.name ? `Owner: ${p.owner.name}` : null,
    p.due_on ? `Due: ${p.due_on}` : null,
    p.current_status_update?.title
      ? `Current status: ${p.current_status_update.title}${p.current_status_update.status_type ? ` (${p.current_status_update.status_type.replace(/_/g, " ")})` : ""}`
      : null,
    "",
    p.notes?.trim() || "No description provided.",
  ]
    .filter(l => l !== null)
    .join("\n");
}

export function asanaStatusText(projectName: string, u: AsanaStatusUpdate): string {
  return [
    `Project status update: ${projectName}`,
    u.title ? `Title: ${u.title}` : null,
    u.status_type ? `Status: ${u.status_type.replace(/_/g, " ")}` : null,
    `Posted: ${day(u.created_at)} by ${u.created_by?.name ?? "Unknown"}`,
    "",
    u.text?.trim() || "No update text.",
  ]
    .filter(l => l !== null)
    .join("\n");
}

// ── Access ───────────────────────────────────────────────────────────────────

function userPrincipals(users: Array<AsanaUserRef | null | undefined>): AccessPrincipal[] {
  const out: AccessPrincipal[] = [];
  for (const u of users) {
    if (!u?.gid) continue;
    out.push({ type: "external_user", provider: ASANA_PROVIDER, id: u.gid });
    if (u.email) out.push({ type: "email", id: u.email.toLowerCase() });
  }
  return out;
}

function dedupe(principals: AccessPrincipal[]): AccessPrincipal[] {
  const seen = new Map<string, AccessPrincipal>();
  for (const p of principals) seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p);
  return [...seen.values()];
}

/** Access for a project from its privacy setting, members and (for team-private projects) team members. */
export function asanaProjectAccess(project: AsanaProject, teamMembers: AsanaUserRef[] | null): DocumentAccessInput {
  const privacy = project.privacy_setting ?? (project.public ? "public_to_workspace" : project.team ? "private_to_team" : "private");
  if (privacy === "public_to_workspace") return { mode: "source" };
  const principals = userPrincipals(project.members ?? []);
  if (privacy === "private_to_team") principals.push(...userPrincipals(teamMembers ?? []));
  return { mode: "restricted", principals: dedupe(principals) };
}

/** A task in several projects: `source` when any is, else the union of their principals. */
export function combineAsanaAccess(list: DocumentAccessInput[]): DocumentAccessInput {
  if (list.length === 0 || list.some(a => a.mode !== "restricted")) return { mode: "source" };
  return { mode: "restricted", principals: dedupe(list.flatMap(a => a.principals ?? [])) };
}

/** A task in no project is visible to its assignee and followers (and the person who connected). */
export function asanaLooseTaskAccess(task: AsanaTask, viewer: AsanaUserRef): DocumentAccessInput {
  return { mode: "restricted", principals: dedupe(userPrincipals([task.assignee, ...(task.followers ?? []), viewer])) };
}

export function accessFingerprint(a: DocumentAccessInput): string {
  const ids = (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();
  return createHash("sha256").update(`${a.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

// ── Identity ─────────────────────────────────────────────────────────────────

export async function recordAsanaIdentity(userId: string, asanaUserGid: string, email?: string | null): Promise<void> {
  await recordExternalIdentity(ASANA_PROVIDER, userId, asanaUserGid, email);
}

/**
 * OAuth scopes requested at connect. Asana's granular scopes do not cover the Events API, webhooks,
 * status updates or story writes yet, so the app is registered with "Full permissions" and asks for
 * `default` (read everything the person can see + create tasks/comments for approved actions).
 * Override with ASANA_OAUTH_SCOPES (space separated) if Asana's granular scopes become sufficient.
 */
export function asanaOAuthScopes(): string {
  return process.env.ASANA_OAUTH_SCOPES?.trim() || "default";
}

export interface AsanaMe {
  gid: string;
  name?: string | null;
  email?: string | null;
  workspaces?: Array<{ gid: string; name: string }>;
}

export async function fetchAsanaMe(client: ProviderClient): Promise<AsanaMe> {
  const res = await client.json<{ data: AsanaMe }>(asanaUrl("/users/me", { opt_fields: `${USER_FIELDS},workspaces.name` }));
  return res.data;
}

// ── Events API ───────────────────────────────────────────────────────────────

export type EventsResult =
  | { kind: "events"; events: AsanaEvent[]; sync: string }
  /** 412: the token was missing, expired or too old. `sync` is a fresh one. */
  | { kind: "resync"; sync: string }
  | { kind: "gone" };

/** Read every page of events after `sync` (or get a first token when `sync` is undefined). */
export async function readAsanaEvents(client: ProviderClient, resourceGid: string, sync: string | undefined, check?: () => void): Promise<EventsResult> {
  const events: AsanaEvent[] = [];
  let token = sync;
  for (let i = 0; i < 50; i++) {
    check?.();
    const res = await client.fetch(asanaUrl("/events", { resource: resourceGid, sync: token }));
    const body = (await readJson(res)) as { data?: AsanaEvent[]; sync?: string; has_more?: boolean } | null;
    if (res.status === 412) {
      if (!body?.sync) throw new Error("Asana answered 412 without a sync token");
      return { kind: "resync", sync: body.sync };
    }
    if (res.status === 404 || res.status === 403) return { kind: "gone" };
    if (!res.ok || !body?.sync) throw new ProviderHttpError(`Asana events HTTP ${res.status}`, res.status, body);
    events.push(...(body.data ?? []));
    token = body.sync;
    if (!body.has_more) break;
  }
  return { kind: "events", events, sync: token! };
}

export interface AsanaEventPlan {
  /** Tasks to fetch again (changed, added, moved, commented). */
  taskGids: Set<string>;
  /** Tasks deleted in Asana: remove their documents. */
  deletedTaskGids: Set<string>;
  projectChanged: boolean;
  projectDeleted: boolean;
  statusChanged: boolean;
}

/** What a batch of project events means for the index. */
export function planAsanaEvents(projectGid: string, events: AsanaEvent[]): AsanaEventPlan {
  const plan: AsanaEventPlan = { taskGids: new Set(), deletedTaskGids: new Set(), projectChanged: false, projectDeleted: false, statusChanged: false };
  for (const e of events) {
    const type = e.resource?.resource_type;
    const gid = e.resource?.gid;
    const parent = e.parent;
    if (!type || !gid) continue;
    if (type === "task") {
      if (e.action === "deleted") {
        plan.deletedTaskGids.add(gid);
        plan.taskGids.delete(gid);
      } else if (!plan.deletedTaskGids.has(gid)) plan.taskGids.add(gid);
      // A subtask's change shows up in its parent's text.
      if (parent?.resource_type === "task" && parent.gid) plan.taskGids.add(parent.gid);
    } else if (type === "story") {
      if (parent?.resource_type === "task" && parent.gid && !plan.deletedTaskGids.has(parent.gid)) plan.taskGids.add(parent.gid);
    } else if (type === "project" && gid === projectGid) {
      if (e.action === "deleted" || e.action === "removed") plan.projectDeleted = true;
      else plan.projectChanged = true;
    } else if (type === "project_status" || type === "status_update") {
      plan.statusChanged = true;
    }
  }
  for (const gid of plan.deletedTaskGids) plan.taskGids.delete(gid);
  return plan;
}

// ── Cursor & hints ───────────────────────────────────────────────────────────

export interface AsanaProjectState {
  /** Events API sync token. */
  sync?: string;
  /** When the last listing (or events run) finished: the `modified_since` of the next resync. */
  syncedAt?: string;
  /** A listing in progress (first sync, expired token or daily reconcile). */
  resync?: { since: string | null; startedAt: string; offset?: string | null };
  /** Access fingerprint. */
  acl?: string;
}

export interface AsanaCursor {
  version: 1;
  projects: Record<string, AsanaProjectState>;
  reconciledAt?: string;
  /** Per workspace: newest modified_at seen for the person's own tasks in no project. */
  looseSince?: Record<string, string>;
}

export function readAsanaCursor(value: unknown): AsanaCursor {
  const v = value as Partial<AsanaCursor> | null;
  if (v && v.version === 1 && v.projects && typeof v.projects === "object") return { ...v, projects: { ...v.projects } } as AsanaCursor;
  return { version: 1, projects: {} };
}

export interface AsanaSyncHint {
  provider: "asana";
  taskGids?: string[];
  projectGids?: string[];
}

export function readAsanaHint(value: unknown): AsanaSyncHint | null {
  const v = value as Partial<AsanaSyncHint> | null;
  return v && v.provider === "asana" ? (v as AsanaSyncHint) : null;
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export interface AsanaSyncDeps extends OAuthDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
  /** Create/remove project webhooks (asana-webhooks.ts). Tests pass a no-op. */
  ensureWebhooks?: (input: { sourceId: string; client: ProviderClient; projects: AsanaProject[] }) => Promise<void>;
}

interface ExistingDoc {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  metadata: unknown;
}

const metaProjects = (metadata: unknown): string[] => {
  const v = (metadata as { projectGids?: unknown } | null)?.projectGids;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

export const syncAsana: ConnectorSync = (sourceId, ctx) => runAsanaSync(sourceId, ctx);

export async function runAsanaSync(sourceId: string, ctx: ConnectorSyncContext, deps: AsanaSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const { runId } = ctx;
  const client = await providerClientForSource(ASANA_OAUTH, source.id, deps);
  const checkTime = syncDeadline(deps.budgetMs, deps.now);
  const cursor = readAsanaCursor(source.syncCursor);
  const hint = readAsanaHint(ctx.hint);
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  let paused = false;
  try {
    // Who connected (ExternalIdentity) and which workspaces to index.
    const me = await fetchAsanaMe(client);
    await recordAsanaIdentity(source.userId, me.gid, me.email);
    const config = (source.config ?? {}) as Record<string, unknown>;
    if (config.asanaUserGid !== me.gid || config.asanaEmail !== (me.email ?? null)) {
      await mergeSourceConfig(source.id, { asanaUserGid: me.gid, asanaEmail: me.email ?? null });
    }
    const chosen = Array.isArray(config.asanaWorkspaceGids) ? new Set((config.asanaWorkspaceGids as unknown[]).map(String)) : null;
    const workspaces = (me.workspaces ?? []).filter(w => !chosen || chosen.has(w.gid));

    // ── Projects and their access ──
    const projects = new Map<string, AsanaProject>();
    for (const ws of workspaces) {
      for (const p of await asanaAll<AsanaProject>(client, "/projects", { workspace: ws.gid, opt_fields: PROJECT_FIELDS }, checkTime)) {
        projects.set(p.gid, { ...p, workspace: p.workspace ?? { gid: ws.gid, name: ws.name } });
      }
    }
    const teamMembers = new Map<string, Promise<AsanaUserRef[]>>();
    const membersOf = (teamGid: string) => {
      let pending = teamMembers.get(teamGid);
      if (!pending) {
        pending = asanaAll<AsanaUserRef>(client, `/teams/${teamGid}/users`, { opt_fields: USER_FIELDS }).catch(err => {
          // Without the team list we keep the project members only (narrower, never wider).
          console.warn(`[Asana] Team ${teamGid} members unavailable: ${err instanceof Error ? err.message : err}`);
          return [];
        });
        teamMembers.set(teamGid, pending);
      }
      return pending;
    };
    const projectAccess = new Map<string, DocumentAccessInput>();
    for (const p of projects.values()) {
      const needsTeam = (p.privacy_setting ?? (p.public ? "public_to_workspace" : "private_to_team")) === "private_to_team" && p.team?.gid;
      projectAccess.set(p.gid, asanaProjectAccess(p, needsTeam ? await membersOf(p.team!.gid) : null));
    }
    const accessForProjects = (gids: string[]) => combineAsanaAccess(gids.map(g => projectAccess.get(g)).filter((a): a is DocumentAccessInput => !!a));

    const existing = new Map<string, ExistingDoc>(
      (
        await prisma.document.findMany({
          where: { sourceId: source.id },
          select: { id: true, externalId: true, sourceUpdatedAt: true, indexStatus: true, metadata: true },
        })
      ).map(d => [d.externalId, d])
    );
    const fresh = (externalId: string, updatedAt: string | null | undefined) => {
      const d = existing.get(externalId);
      return Boolean(updatedAt && d && d.indexStatus === "indexed" && d.sourceUpdatedAt && d.sourceUpdatedAt.getTime() === new Date(updatedAt).getTime());
    };
    const remove = async (externalIds: string[]) => {
      const present = [...new Set(externalIds)].filter(id => existing.has(id));
      if (present.length === 0) return;
      await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
      for (const id of present) existing.delete(id);
    };

    // Access changes: re-apply to every document of a project whose members or privacy changed.
    for (const [gid, access] of projectAccess) {
      const key = accessFingerprint(access);
      const state = (cursor.projects[gid] ??= {});
      if (state.acl && state.acl !== key) {
        for (const doc of existing.values()) {
          const gids = metaProjects(doc.metadata);
          if (gids.includes(gid)) await applyDocumentAccess(prisma, doc.id, accessForProjects(gids.filter(g => projects.has(g))));
        }
      }
      state.acl = key;
    }

    // ── Writers ──
    const writeProject = async (p: AsanaProject, force = false) => {
      const externalId = asanaProjectId(p.gid);
      if (!force && fresh(externalId, p.modified_at)) return false;
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: `Project: ${p.name}`,
        url: p.permalink_url ?? null,
        fileType: "asana_project",
        content: asanaProjectText(p),
        sourceUpdatedAt: p.modified_at ? new Date(p.modified_at) : null,
        access: projectAccess.get(p.gid) ?? { mode: "source" },
        metadata: { ...scopeMetadata(ASANA_PROVIDER, []), projectGids: [p.gid], workspaceGid: p.workspace?.gid ?? null, team: p.team?.name ?? null },
      });
      return true;
    };

    const writeStatusUpdates = async (p: AsanaProject) => {
      const updates = await asanaAll<AsanaStatusUpdate>(client, "/status_updates", { parent: p.gid, opt_fields: STATUS_FIELDS }, checkTime);
      const live = new Set<string>();
      for (const u of updates) {
        const externalId = asanaStatusId(p.gid, u.gid);
        live.add(externalId);
        const updatedAt = u.modified_at ?? u.created_at;
        if (fresh(externalId, updatedAt)) continue;
        await upsertDocument({
          runId,
          sourceId: source.id,
          externalId,
          title: `Status update: ${p.name}${u.created_at ? ` (${day(u.created_at)})` : ""}`,
          url: p.permalink_url ?? null,
          fileType: "asana_status_update",
          content: asanaStatusText(p.name, u),
          sourceUpdatedAt: updatedAt ? new Date(updatedAt) : null,
          access: projectAccess.get(p.gid) ?? { mode: "source" },
          metadata: { ...scopeMetadata(ASANA_PROVIDER, []), projectGids: [p.gid] },
        });
      }
      await remove([...existing.keys()].filter(id => id.startsWith(statusPrefix(p.gid)) && !live.has(id)));
    };

    const fetchTask = async (gid: string): Promise<AsanaTask | null> => {
      const res = await client.fetch(asanaUrl(`/tasks/${gid}`, { opt_fields: TASK_FIELDS }));
      if (res.status === 404 || res.status === 403 || res.status === 410) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const body = (await readJson(res)) as { data?: AsanaTask } | null;
      if (!res.ok || !body?.data) throw new ProviderHttpError(`Asana task HTTP ${res.status}`, res.status, body);
      return body.data;
    };

    /** Index a task we just read (or remove it when it no longer belongs here). */
    const writeTask = async (task: AsanaTask, force: boolean): Promise<void> => {
      const externalId = asanaTaskId(task.gid);
      const memberProjects = (task.memberships ?? []).map(m => m.project?.gid).filter((g): g is string => !!g);
      const indexed = memberProjects.filter(g => projects.has(g));
      if (indexed.length === 0) {
        // A subtask lives in its parent's text; a task only in projects we don't index is not ours.
        if (task.parent?.gid || memberProjects.length > 0) return remove([externalId]);
      }
      if (!force && fresh(externalId, task.modified_at)) return;
      const stories = await asanaAll<AsanaStory>(client, `/tasks/${task.gid}/stories`, { opt_fields: STORY_FIELDS });
      const subtasks = task.num_subtasks === 0 ? [] : await asanaAll<AsanaSubtask>(client, `/tasks/${task.gid}/subtasks`, { opt_fields: SUBTASK_FIELDS });
      const access = indexed.length ? accessForProjects(indexed) : asanaLooseTaskAccess(task, me);
      const written = await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: task.name || "Untitled task",
        url: task.permalink_url ?? null,
        fileType: "asana_task",
        content: asanaTaskText(task, stories, subtasks),
        sourceUpdatedAt: new Date(task.modified_at),
        access,
        metadata: {
          ...scopeMetadata(ASANA_PROVIDER, []),
          projectGids: indexed,
          workspaceGid: task.workspace?.gid ?? null,
          completed: Boolean(task.completed),
          assignee: task.assignee?.name ?? null,
          due: task.due_at ?? task.due_on ?? null,
        },
      });
      existing.set(externalId, { id: written.documentId, sourceUpdatedAt: new Date(task.modified_at), indexStatus: "indexed", metadata: { projectGids: indexed } });
    };

    const refreshTask = async (gid: string) => {
      checkTime();
      const task = await fetchTask(gid);
      if (!task) return remove([asanaTaskId(gid)]);
      if (task.parent?.gid && !(task.memberships ?? []).some(m => m.project?.gid && projects.has(m.project.gid))) {
        // A subtask changed: its parent's document holds it.
        const parent = await fetchTask(task.parent.gid);
        if (parent) await writeTask(parent, true);
        return remove([asanaTaskId(gid)]);
      }
      await writeTask(task, true);
    };

    /** List a project's tasks (resumable), then compare ids with ours to find deletions. */
    const listProject = async (p: AsanaProject, state: AsanaProjectState) => {
      const resync = state.resync!;
      for (;;) {
        checkTime();
        const page: Page<AsanaTask> = await client.json<Page<AsanaTask>>(
          asanaUrl("/tasks", { project: p.gid, opt_fields: TASK_FIELDS, modified_since: resync.since, limit: 100, offset: resync.offset })
        );
        for (const task of page.data ?? []) {
          checkTime();
          await writeTask(task, false);
        }
        resync.offset = page.next_page?.offset ?? null;
        await saveCursor();
        if (!resync.offset) break;
      }
      // Deletions: our tasks of this project that Asana no longer lists there.
      const live = new Set((await asanaAll<{ gid: string }>(client, "/tasks", { project: p.gid, opt_fields: "gid" }, checkTime)).map(t => t.gid));
      const missing = [...existing.entries()]
        .filter(([id, d]) => id.startsWith("asana-task-") && metaProjects(d.metadata).includes(p.gid) && !live.has(id.slice("asana-task-".length)))
        .map(([id]) => id.slice("asana-task-".length));
      for (const gid of missing) await refreshTask(gid);
      await writeStatusUpdates(p);
      state.syncedAt = resync.startedAt;
      delete state.resync;
      await saveCursor();
    };

    const syncProject = async (p: AsanaProject) => {
      const state = (cursor.projects[p.gid] ??= {});
      const projectChanged = await writeProject(p);
      if (!state.resync) {
        const result = await readAsanaEvents(client, p.gid, state.sync, checkTime);
        if (result.kind === "gone") return; // no longer visible: handled with the removed projects next run
        if (result.kind === "resync") {
          state.resync = {
            since: state.syncedAt ? new Date(Date.parse(state.syncedAt) - MODIFIED_SINCE_MARGIN_MS).toISOString() : null,
            startedAt: new Date().toISOString(),
          };
          state.sync = result.sync;
          await saveCursor();
        } else {
          const plan = planAsanaEvents(p.gid, result.events);
          await remove([...plan.deletedTaskGids].map(asanaTaskId));
          for (const gid of plan.taskGids) await refreshTask(gid);
          if (plan.projectChanged) await writeProject(p, true);
          if (plan.statusChanged || projectChanged) await writeStatusUpdates(p);
          state.sync = result.sync;
          state.syncedAt = new Date().toISOString();
          await saveCursor();
          return;
        }
      }
      await listProject(p, state);
    };

    const removeProject = async (gid: string) => {
      const docs = [...existing.entries()].filter(([, d]) => metaProjects(d.metadata).includes(gid));
      const others: string[] = [];
      const drop: string[] = [asanaProjectId(gid)];
      for (const [id, d] of docs) {
        const rest = metaProjects(d.metadata).filter(g => g !== gid && projects.has(g));
        if (id.startsWith("asana-task-") && rest.length) others.push(id.slice("asana-task-".length));
        else drop.push(id);
      }
      await remove(drop);
      for (const t of others) await refreshTask(t);
      delete cursor.projects[gid];
      await saveCursor();
    };

    // Hinted tasks (from webhooks) first.
    for (const gid of new Set(hint?.taskGids ?? [])) await refreshTask(gid);

    // Projects that disappeared (deleted, or the person lost access) take their documents along.
    const known = new Set<string>();
    for (const id of existing.keys()) if (id.startsWith("asana-project-") && !id.includes("-status-")) known.add(id.slice("asana-project-".length));
    for (const gid of Object.keys(cursor.projects)) known.add(gid);
    for (const gid of known) if (!projects.has(gid)) await removeProject(gid);

    // Daily reconcile: re-list every project (catches missed events and deletions).
    const reconcileDue =
      ctx.trigger !== "webhook" && (ctx.trigger === "manual" || !cursor.reconciledAt || Date.now() - Date.parse(cursor.reconciledAt) > RECONCILE_EVERY_MS);
    if (reconcileDue) {
      for (const p of projects.values()) {
        const state = (cursor.projects[p.gid] ??= {});
        if (state.sync && !state.resync) {
          state.resync = {
            since: state.syncedAt ? new Date(Date.parse(state.syncedAt) - MODIFIED_SINCE_MARGIN_MS).toISOString() : null,
            startedAt: new Date().toISOString(),
          };
        }
      }
      cursor.reconciledAt = new Date().toISOString();
      await saveCursor();
    }

    // Hinted projects first, then the rest (oldest-synced first, so a paused run is fair).
    const hinted = new Set(hint?.projectGids ?? []);
    const order = [...projects.values()].sort((a, b) => {
      const ha = hinted.has(a.gid) ? 0 : 1;
      const hb = hinted.has(b.gid) ? 0 : 1;
      if (ha !== hb) return ha - hb;
      return (cursor.projects[a.gid]?.syncedAt ?? "").localeCompare(cursor.projects[b.gid]?.syncedAt ?? "");
    });
    for (const p of order) {
      checkTime();
      await syncProject(p);
    }

    // The person's own tasks that are in no project (My Tasks), by modified_since.
    cursor.looseSince ??= {};
    for (const ws of workspaces) {
      checkTime();
      const since = cursor.looseSince[ws.gid];
      const startedAt = new Date().toISOString();
      const tasks = await asanaAll<AsanaTask>(
        client,
        "/tasks",
        { assignee: "me", workspace: ws.gid, opt_fields: TASK_FIELDS, modified_since: since ? new Date(Date.parse(since) - MODIFIED_SINCE_MARGIN_MS).toISOString() : null },
        checkTime
      );
      for (const task of tasks) {
        if ((task.memberships ?? []).length > 0 || task.parent?.gid) continue; // project tasks are handled above
        checkTime();
        await writeTask(task, false);
      }
      cursor.looseSince[ws.gid] = startedAt;
      await saveCursor();
    }
    if (reconcileDue) {
      // Loose tasks have no event stream: check that each still exists.
      for (const [id, d] of [...existing.entries()]) {
        if (id.startsWith("asana-task-") && metaProjects(d.metadata).length === 0) await refreshTask(id.slice("asana-task-".length));
      }
    }

    await (deps.ensureWebhooks ?? defaultEnsureWebhooks)({ sourceId: source.id, client, projects: [...projects.values()] }).catch(err =>
      console.warn("[Asana] Webhook setup failed:", err instanceof Error ? err.message : err)
    );
  } catch (err) {
    if (!(err instanceof OutOfTime)) {
      await saveCursor().catch(() => undefined);
      throw err;
    }
    paused = true;
    await saveCursor();
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[Asana] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Asana: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleWorkFilesContinuation } = await import("@/lib/jobs/register/work-files");
  await scheduleWorkFilesContinuation(source);
}

async function defaultEnsureWebhooks(input: { sourceId: string; client: ProviderClient; projects: AsanaProject[] }) {
  const { ensureAsanaWebhooks } = await import("./asana-webhooks");
  await ensureAsanaWebhooks(input);
}

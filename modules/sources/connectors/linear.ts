/**
 * Linear connector (CON-02, CON-05, CON-06, CON-09, CON-10, CON-13).
 *
 * Indexes issues (with every comment), projects (description + long-form content), project updates
 * and documents, through linear-client.ts (token refresh, retries, rate limits).
 *
 * Sync model (Source.syncCursor, see LinearCursor):
 *  - Each kind is read newest-updated first with `filter: { updatedAt: { gt: <since> } }`. The pass
 *    saves its page cursor as it goes, so a run that hits its time budget resumes on the next run;
 *    when a pass ends, `since` moves to the newest updatedAt it saw. First run = full backfill.
 *  - Items whose updatedAt matches the stored document are skipped.
 *  - Deletions: trashed issues and archived projects/documents/updates are removed when the pass sees
 *    them; a daily reconcile lists every id and removes documents whose item is gone; webhooks remove
 *    items at once (app/api/webhooks/linear). Archived (not trashed) issues stay searchable: Linear
 *    auto-archives finished work and it is still history people ask about.
 *
 * Access: issues in private teams → `restricted` to that team's members (`external_user` provider
 * "linear" + their emails); projects, updates and documents follow their project's teams (restricted
 * only when every team is private); everything else → `source`. When a team's privacy or members
 * change, every document of that team gets the new list.
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import {
  upsertDocument,
  deleteDocuments,
  applyDocumentAccess,
  type AccessPrincipal,
  type DocumentAccessInput,
} from "@/modules/sources/pipeline";
import { linearClientForSource, type LinearClient, type LinearDeps } from "./linear-client";

export const LINEAR_PROVIDER = "linear";
const RECONCILE_EVERY_MS = 24 * 3600_000;
const DEFAULT_BUDGET_MS = 200_000;

// ── External ids ─────────────────────────────────────────────────────────────

export const linearIssueId = (id: string) => `linear-issue-${id}`;
export const linearProjectId = (id: string) => `linear-project-${id}`;
export const linearProjectUpdateId = (projectId: string, id: string) => `linear-project-${projectId}-update-${id}`;
export const linearDocumentId = (id: string) => `linear-document-${id}`;

// ── State ────────────────────────────────────────────────────────────────────

export type LinearKind = "issues" | "projects" | "projectUpdates" | "documents";
const KINDS: LinearKind[] = ["issues", "projects", "projectUpdates", "documents"];

interface PassCursor {
  /** Newest updatedAt fully processed. */
  since?: string;
  /** A pass in progress: page cursor and the newest updatedAt it has seen. */
  running?: { after?: string | null; max?: string };
}

export interface LinearCursor {
  version: 2;
  passes: Partial<Record<LinearKind, PassCursor>>;
  reconciledAt?: string;
  /** Access fingerprint per team. */
  teamAcl?: Record<string, string>;
}

export function readLinearCursor(value: unknown): LinearCursor {
  const v = value as Partial<LinearCursor> | null;
  if (v && v.version === 2 && v.passes) return { ...v, passes: { ...v.passes } } as LinearCursor;
  return { version: 2, passes: {} };
}

export interface LinearSyncHint {
  provider: "linear";
  issueIds?: string[];
  projectIds?: string[];
  projectUpdateIds?: string[];
  documentIds?: string[];
}

export function readLinearHint(value: unknown): LinearSyncHint | null {
  const v = value as Partial<LinearSyncHint> | null;
  return v && v.provider === "linear" ? (v as LinearSyncHint) : null;
}

export interface LinearSyncDeps extends LinearDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

class OutOfTime extends Error {}

// ── GraphQL ──────────────────────────────────────────────────────────────────

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}
interface Conn<T> {
  nodes: T[];
  pageInfo: PageInfo;
}
interface Named {
  id?: string;
  name?: string | null;
}
interface CommentNode {
  id: string;
  body: string;
  createdAt: string;
  user?: { name?: string | null } | null;
}
interface IssueNode {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url: string;
  createdAt?: string;
  updatedAt: string;
  archivedAt?: string | null;
  trashed?: boolean | null;
  priority?: number | null;
  dueDate?: string | null;
  state?: { name?: string; type?: string } | null;
  assignee?: Named | null;
  creator?: Named | null;
  team?: { id: string; name: string; key?: string } | null;
  project?: { id: string; name: string } | null;
  cycle?: { name?: string | null; number?: number | null } | null;
  labels?: { nodes: Array<{ name: string }> } | null;
  comments?: Conn<CommentNode> | null;
}
interface TeamsRef {
  teams?: { nodes: Array<{ id: string }> } | null;
}
interface ProjectNode extends TeamsRef {
  id: string;
  name: string;
  description?: string | null;
  content?: string | null;
  url: string;
  updatedAt: string;
  archivedAt?: string | null;
  targetDate?: string | null;
  status?: { name?: string | null } | null;
  lead?: Named | null;
}
interface ProjectUpdateNode {
  id: string;
  body: string;
  url: string;
  createdAt?: string;
  updatedAt: string;
  archivedAt?: string | null;
  health?: string | null;
  user?: Named | null;
  project?: ({ id: string; name: string } & TeamsRef) | null;
}
interface DocumentNode {
  id: string;
  title: string;
  content?: string | null;
  url: string;
  updatedAt: string;
  archivedAt?: string | null;
  creator?: Named | null;
  project?: ({ id: string; name: string } & TeamsRef) | null;
}

const COMMENTS = `comments(first: 50) { pageInfo { hasNextPage endCursor } nodes { id body createdAt user { name } } }`;
const ISSUE_FIELDS = `
  id identifier title description url createdAt updatedAt archivedAt trashed priority dueDate
  state { name type } assignee { name } creator { name }
  team { id name key } project { id name } cycle { name number }
  labels(first: 20) { nodes { name } }
  ${COMMENTS}`;
const TEAM_IDS = `teams(first: 20) { nodes { id } }`;
const PROJECT_FIELDS = `id name description content url updatedAt archivedAt targetDate status { name } lead { name } ${TEAM_IDS}`;
const PROJECT_UPDATE_FIELDS = `id body url createdAt updatedAt archivedAt health user { name } project { id name ${TEAM_IDS} }`;
const DOCUMENT_FIELDS = `id title content url updatedAt archivedAt creator { name } project { id name ${TEAM_IDS} }`;

const LIST_FIELDS: Record<LinearKind, { field: string; fields: string; archived: boolean }> = {
  issues: { field: "issues", fields: ISSUE_FIELDS, archived: true },
  projects: { field: "projects", fields: PROJECT_FIELDS, archived: true },
  projectUpdates: { field: "projectUpdates", fields: PROJECT_UPDATE_FIELDS, archived: true },
  documents: { field: "documents", fields: DOCUMENT_FIELDS, archived: true },
};

function listQuery(kind: LinearKind): string {
  const { field, fields, archived } = LIST_FIELDS[kind];
  return `query($after: String, $filter: ${filterType(kind)}) {
    ${field}(first: 50, after: $after, orderBy: updatedAt, includeArchived: ${archived}, filter: $filter) {
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }`;
}

function filterType(kind: LinearKind): string {
  return { issues: "IssueFilter", projects: "ProjectFilter", projectUpdates: "ProjectUpdateFilter", documents: "DocumentFilter" }[kind];
}

const ONE_QUERY: Record<LinearKind, string> = {
  issues: `query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`,
  projects: `query($id: String!) { project(id: $id) { ${PROJECT_FIELDS} } }`,
  projectUpdates: `query($id: String!) { projectUpdate(id: $id) { ${PROJECT_UPDATE_FIELDS} } }`,
  documents: `query($id: String!) { document(id: $id) { ${DOCUMENT_FIELDS} } }`,
};
const ONE_FIELD: Record<LinearKind, string> = { issues: "issue", projects: "project", projectUpdates: "projectUpdate", documents: "document" };

const ID_QUERIES: Record<LinearKind, string> = {
  issues: `query($after: String) { issues(first: 250, after: $after, includeArchived: true) { pageInfo { hasNextPage endCursor } nodes { id trashed } } }`,
  projects: `query($after: String) { projects(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id } } }`,
  projectUpdates: `query($after: String) { projectUpdates(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id project { id } } } }`,
  documents: `query($after: String) { documents(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id } } }`,
};

const MORE_COMMENTS = `query($id: String!, $after: String) {
  issue(id: $id) { comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id body createdAt user { name } } } }
}`;

const TEAMS_QUERY = `query($after: String) { teams(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name key private } } }`;
const TEAM_MEMBERS_QUERY = `query($id: String!, $after: String) {
  team(id: $id) { members(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id email active } } }
}`;
const VIEWER_QUERY = `query { viewer { id email name } organization { id name urlKey } }`;

async function allPages<T>(fetchPage: (after: string | null) => Promise<Conn<T> | null>): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await fetchPage(after);
    if (!page) break;
    out.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  return out;
}

// ── Text ─────────────────────────────────────────────────────────────────────

const PRIORITY = ["No priority", "Urgent", "High", "Medium", "Low"];
const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : "");

export function linearIssueText(issue: IssueNode, comments: CommentNode[]): string {
  const labels = issue.labels?.nodes?.map(l => l.name).join(", ");
  const commentLines = [...comments]
    .filter(c => c.body?.trim())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(c => `[${day(c.createdAt)}] ${c.user?.name ?? "Unknown"}: ${c.body.trim()}`);
  return [
    `Issue: ${issue.identifier}`,
    `Title: ${issue.title}`,
    `State: ${issue.state?.name ?? "Unknown"}${issue.state?.type ? ` (${issue.state.type})` : ""}${issue.archivedAt ? " · Archived" : ""}`,
    `Priority: ${PRIORITY[issue.priority ?? 0] ?? "Unknown"}`,
    `Assignee: ${issue.assignee?.name ?? "Unassigned"}`,
    issue.creator?.name ? `Created by: ${issue.creator.name}` : null,
    `Team: ${issue.team?.name ?? "Unknown"}`,
    issue.project ? `Project: ${issue.project.name}` : null,
    issue.cycle?.number ? `Cycle: ${issue.cycle.name || `Cycle ${issue.cycle.number}`}` : null,
    labels ? `Labels: ${labels}` : null,
    issue.dueDate ? `Due: ${issue.dueDate}` : null,
    "",
    "Description:",
    issue.description?.trim() || "No description provided.",
    "",
    commentLines.length ? `Comments (${commentLines.length}):\n${commentLines.join("\n")}` : "Comments: None",
  ]
    .filter(l => l !== null)
    .join("\n");
}

export function linearProjectText(p: ProjectNode): string {
  return [
    `Project: ${p.name}`,
    p.status?.name ? `Status: ${p.status.name}` : null,
    p.lead?.name ? `Lead: ${p.lead.name}` : null,
    p.targetDate ? `Target date: ${p.targetDate}` : null,
    "",
    p.description?.trim() || null,
    p.content?.trim() ? `\n${p.content.trim()}` : null,
  ]
    .filter(l => l !== null)
    .join("\n");
}

export function linearProjectUpdateText(u: ProjectUpdateNode): string {
  return [
    `Project update: ${u.project?.name ?? "Unknown project"}`,
    `Posted: ${day(u.createdAt ?? u.updatedAt)} by ${u.user?.name ?? "Unknown"}`,
    u.health ? `Health: ${u.health}` : null,
    "",
    u.body?.trim() || "No update text.",
  ]
    .filter(l => l !== null)
    .join("\n");
}

// ── Access ───────────────────────────────────────────────────────────────────

interface TeamInfo {
  id: string;
  name: string;
  private: boolean;
}

export function teamAccess(team: TeamInfo | undefined, members: Array<{ id: string; email?: string | null }> | null, viewerId: string | null): DocumentAccessInput {
  if (!team || !team.private) return { mode: "source" };
  const principals: AccessPrincipal[] = [];
  for (const m of members ?? []) {
    principals.push({ type: "external_user", provider: LINEAR_PROVIDER, id: m.id });
    if (m.email) principals.push({ type: "email", id: m.email.toLowerCase() });
  }
  if (viewerId && !(members ?? []).some(m => m.id === viewerId)) principals.push({ type: "external_user", provider: LINEAR_PROVIDER, id: viewerId });
  return { mode: "restricted", principals };
}

/** Union of several teams' access: `source` if any of them is (or no team is given). */
export function combineAccess(list: DocumentAccessInput[]): DocumentAccessInput {
  if (list.length === 0 || list.some(a => a.mode !== "restricted")) return { mode: "source" };
  const seen = new Map<string, AccessPrincipal>();
  for (const a of list) for (const p of a.principals ?? []) seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p);
  return { mode: "restricted", principals: [...seen.values()] };
}

function accessFingerprint(a: DocumentAccessInput): string {
  const ids = (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();
  return createHash("sha256").update(`${a.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

class TeamAccess {
  teams = new Map<string, TeamInfo>();
  private members = new Map<string, Promise<Array<{ id: string; email?: string | null }>>>();
  constructor(private client: LinearClient, private viewerId: string | null) {}

  async load(): Promise<void> {
    const teams = await allPages<TeamInfo>(async after =>
      (await this.client.query<{ teams: Conn<TeamInfo> }>(TEAMS_QUERY, { after })).teams
    );
    for (const t of teams) this.teams.set(t.id, t);
  }

  private teamMembers(teamId: string) {
    let pending = this.members.get(teamId);
    if (!pending) {
      pending = allPages<{ id: string; email?: string | null; active?: boolean }>(async after =>
        (await this.client.query<{ team: { members: Conn<{ id: string; email?: string | null; active?: boolean }> } | null }>(TEAM_MEMBERS_QUERY, { id: teamId, after })).team?.members ?? null
      ).then(ms => ms.filter(m => m.active !== false));
      this.members.set(teamId, pending);
    }
    return pending;
  }

  async forTeam(teamId: string | null | undefined): Promise<DocumentAccessInput> {
    if (!teamId) return { mode: "source" };
    const team = this.teams.get(teamId);
    // A team we cannot see (e.g. a private team the connecting user left): only the owner keeps it.
    if (!team) return { mode: "restricted", principals: this.viewerId ? [{ type: "external_user", provider: LINEAR_PROVIDER, id: this.viewerId }] : [] };
    if (!team.private) return { mode: "source" };
    return teamAccess(team, await this.teamMembers(teamId), this.viewerId);
  }

  async forTeams(teamIds: string[]): Promise<DocumentAccessInput> {
    if (teamIds.length === 0) return { mode: "source" };
    return combineAccess(await Promise.all(teamIds.map(id => this.forTeam(id))));
  }
}

// ── Identity ─────────────────────────────────────────────────────────────────

export async function recordLinearIdentity(userId: string, linearUserId: string, email?: string | null): Promise<void> {
  if (!linearUserId) return;
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider: LINEAR_PROVIDER, externalId: linearUserId } },
    create: { userId, provider: LINEAR_PROVIDER, externalId: linearUserId, email: email?.toLowerCase() ?? null },
    update: { userId, ...(email ? { email: email.toLowerCase() } : {}) },
  });
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncLinear(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runLinearSync(sourceId, ctx);
}

interface Existing {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  metadata: unknown;
}

export async function runLinearSync(sourceId: string, ctx: ConnectorSyncContext, deps: LinearSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;

  const client = await linearClientForSource(source.id, deps);
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const checkTime = () => {
    if (Date.now() > deadline) throw new OutOfTime();
  };
  const cursor = readLinearCursor(source.syncCursor);
  const hint = readLinearHint(ctx.hint);
  const { runId } = ctx;
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  // Who connected (ExternalIdentity) and which Linear organization (webhook routing).
  const me = await client.query<{ viewer: { id: string; email?: string | null }; organization: { id: string; name: string; urlKey?: string } }>(VIEWER_QUERY);
  await recordLinearIdentity(source.userId, me.viewer.id, me.viewer.email);
  const config = (source.config ?? {}) as Record<string, unknown>;
  if (config.linearOrgId !== me.organization.id) {
    await prisma.source.updateMany({
      where: { id: source.id },
      data: { config: { ...config, linearOrgId: me.organization.id, linearOrgName: me.organization.name } },
    });
  }

  const access = new TeamAccess(client, me.viewer.id);
  await access.load();

  const existing = new Map<string, Existing>(
    (
      await prisma.document.findMany({
        where: { sourceId: source.id },
        select: { id: true, externalId: true, sourceUpdatedAt: true, indexStatus: true, metadata: true },
      })
    ).map(d => [d.externalId, d])
  );
  const fresh = (externalId: string, updatedAt: string) => {
    const d = existing.get(externalId);
    return Boolean(d && d.indexStatus === "indexed" && d.sourceUpdatedAt && d.sourceUpdatedAt.getTime() === new Date(updatedAt).getTime());
  };
  const remove = async (externalIds: string[]) => {
    const present = externalIds.filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };

  // ── Team access changes: re-apply to every document of the team ──
  cursor.teamAcl ??= {};
  for (const team of access.teams.values()) {
    const a = await access.forTeam(team.id);
    const key = accessFingerprint(a);
    if (cursor.teamAcl[team.id] && cursor.teamAcl[team.id] !== key) {
      for (const doc of existing.values()) {
        const teamIds = (doc.metadata as { teamIds?: string[] } | null)?.teamIds ?? [];
        if (teamIds.includes(team.id)) await applyDocumentAccess(prisma, doc.id, await access.forTeams(teamIds));
      }
    }
    cursor.teamAcl[team.id] = key;
  }
  await saveCursor();

  // ── Writers per kind ──
  const teamIdsOf = (ref: TeamsRef | null | undefined) => (ref?.teams?.nodes ?? []).map(t => t.id);

  const handlers: Record<LinearKind, (node: never, force: boolean) => Promise<void>> = {
    issues: async (issue: IssueNode, force: boolean) => {
      const externalId = linearIssueId(issue.id);
      if (issue.trashed) return remove([externalId]);
      if (!force && fresh(externalId, issue.updatedAt)) return;
      const comments = [...(issue.comments?.nodes ?? [])];
      let page = issue.comments?.pageInfo;
      while (page?.hasNextPage) {
        const more = await client.query<{ issue: { comments: Conn<CommentNode> } | null }>(MORE_COMMENTS, { id: issue.id, after: page.endCursor });
        if (!more.issue) break;
        comments.push(...more.issue.comments.nodes);
        page = more.issue.comments.pageInfo;
      }
      const teamIds = issue.team?.id ? [issue.team.id] : [];
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: `${issue.identifier}: ${issue.title}`,
        url: issue.url,
        fileType: "linear_issue",
        content: linearIssueText(issue, comments),
        sourceUpdatedAt: new Date(issue.updatedAt),
        access: await access.forTeams(teamIds),
        metadata: {
          ...scopeMetadata("linear", [
            issue.team?.id ? { type: "linear_team", id: issue.team.id, name: issue.team.name } : null,
            issue.project?.id ? { type: "linear_project", id: issue.project.id, name: issue.project.name } : null,
          ]),
          teamIds,
          identifier: issue.identifier,
        },
      });
    },
    projects: async (p: ProjectNode, force: boolean) => {
      const externalId = linearProjectId(p.id);
      if (p.archivedAt) {
        const updates = [...existing.keys()].filter(id => id.startsWith(`linear-project-${p.id}-update-`));
        return remove([externalId, ...updates]);
      }
      if (!force && fresh(externalId, p.updatedAt)) return;
      const teamIds = teamIdsOf(p);
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: `Project: ${p.name}`,
        url: p.url,
        fileType: "linear_project",
        content: linearProjectText(p),
        sourceUpdatedAt: new Date(p.updatedAt),
        access: await access.forTeams(teamIds),
        metadata: { ...scopeMetadata("linear", [{ type: "linear_project", id: p.id, name: p.name }]), teamIds },
      });
    },
    projectUpdates: async (u: ProjectUpdateNode, force: boolean) => {
      if (!u.project) return;
      const externalId = linearProjectUpdateId(u.project.id, u.id);
      if (u.archivedAt) return remove([externalId]);
      if (!force && fresh(externalId, u.updatedAt)) return;
      const teamIds = teamIdsOf(u.project);
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: `Project update: ${u.project.name} (${day(u.createdAt ?? u.updatedAt)})`,
        url: u.url,
        fileType: "linear_project_update",
        content: linearProjectUpdateText(u),
        sourceUpdatedAt: new Date(u.updatedAt),
        access: await access.forTeams(teamIds),
        metadata: { ...scopeMetadata("linear", [{ type: "linear_project", id: u.project.id, name: u.project.name }]), teamIds },
      });
    },
    documents: async (d: DocumentNode, force: boolean) => {
      const externalId = linearDocumentId(d.id);
      if (d.archivedAt) return remove([externalId]);
      if (!force && fresh(externalId, d.updatedAt)) return;
      const teamIds = teamIdsOf(d.project);
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: d.title,
        url: d.url,
        fileType: "linear_document",
        content: [d.title, d.project ? `Project: ${d.project.name}` : null, d.creator?.name ? `Author: ${d.creator.name}` : null, "", d.content ?? ""]
          .filter(l => l !== null)
          .join("\n"),
        sourceUpdatedAt: new Date(d.updatedAt),
        access: await access.forTeams(teamIds),
        metadata: {
          ...scopeMetadata("linear", [d.project ? { type: "linear_project", id: d.project.id, name: d.project.name } : null]),
          teamIds,
        },
      });
    },
  };

  const runPass = async (kind: LinearKind) => {
    const state = (cursor.passes[kind] ??= {});
    const running = (state.running ??= {});
    const query = listQuery(kind);
    for (;;) {
      checkTime();
      const filter = state.since ? { updatedAt: { gt: state.since } } : undefined;
      const data = await client.query<Record<string, Conn<{ updatedAt: string }>>>(query, { after: running.after ?? null, filter });
      const conn = data[LIST_FIELDS[kind].field];
      for (const node of conn?.nodes ?? []) {
        if (!running.max || node.updatedAt > running.max) running.max = node.updatedAt;
        checkTime();
        await handlers[kind](node as never, false);
      }
      running.after = conn?.pageInfo.endCursor ?? null;
      await saveCursor();
      if (!conn?.pageInfo.hasNextPage) break;
    }
    state.since = running.max ?? state.since;
    delete state.running;
    await saveCursor();
  };

  const fetchOne = async (kind: LinearKind, id: string): Promise<unknown | null> => {
    try {
      const data = await client.query<Record<string, unknown>>(ONE_QUERY[kind], { id });
      return data[ONE_FIELD[kind]] ?? null;
    } catch (err) {
      if (err instanceof Error && /not found|could not find|entity not found/i.test(err.message)) return null;
      throw err;
    }
  };

  let paused = false;
  try {
    // Hinted items (from webhooks) first, fetched even if they look current.
    const hinted: Array<[LinearKind, string[] | undefined, (id: string) => string[]]> = [
      ["issues", hint?.issueIds, id => [linearIssueId(id)]],
      ["projects", hint?.projectIds, id => [linearProjectId(id)]],
      ["projectUpdates", hint?.projectUpdateIds, id => [...existing.keys()].filter(k => k.endsWith(`-update-${id}`))],
      ["documents", hint?.documentIds, id => [linearDocumentId(id)]],
    ];
    for (const [kind, ids, externalIdsOf] of hinted) {
      for (const id of new Set(ids ?? [])) {
        checkTime();
        const node = await fetchOne(kind, id);
        if (node) await handlers[kind](node as never, true);
        else await remove(externalIdsOf(id));
      }
    }

    for (const kind of KINDS) await runPass(kind);

    const reconcileDue = ctx.trigger !== "webhook" && (!cursor.reconciledAt || Date.now() - Date.parse(cursor.reconciledAt) > RECONCILE_EVERY_MS || ctx.trigger === "manual");
    if (reconcileDue) {
      const live = new Set<string>();
      for (const kind of KINDS) {
        const nodes = await allPages<{ id: string; trashed?: boolean | null; project?: { id: string } | null }>(async after => {
          checkTime();
          const data = await client.query<Record<string, Conn<{ id: string; trashed?: boolean | null; project?: { id: string } | null }>>>(ID_QUERIES[kind], { after });
          return data[LIST_FIELDS[kind].field] ?? null;
        });
        for (const n of nodes) {
          if (kind === "issues" && !n.trashed) live.add(linearIssueId(n.id));
          if (kind === "projects") live.add(linearProjectId(n.id));
          if (kind === "projectUpdates" && n.project) live.add(linearProjectUpdateId(n.project.id, n.id));
          if (kind === "documents") live.add(linearDocumentId(n.id));
        }
      }
      // Everything this connector writes starts with "linear-"; anything else is not ours to judge.
      await remove([...existing.keys()].filter(id => id.startsWith("linear-") && !live.has(id)));
      cursor.reconciledAt = new Date().toISOString();
      await saveCursor();
    }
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
      console.error("[Linear] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Linear: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleSyncContinuation } = await import("@/lib/jobs/register/github-linear");
  await scheduleSyncContinuation(source);
}


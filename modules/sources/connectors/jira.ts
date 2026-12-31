/**
 * Jira Cloud connector (CON-19, with CON-02/05/06/10/13 on the shared pipeline).
 *
 * Indexes every issue the connecting person can browse (summary, description ADF → text, status,
 * type, priority, assignee, reporter, labels, components, sprint, epic/parent, every visible comment)
 * and one document per project (name, key, lead, description). Calls go through atlassian-client.ts
 * (rotating refresh tokens, retries, 429 handling).
 *
 * Sync model (Source.syncCursor, see JiraCursor):
 *  - Enhanced JQL search (POST /rest/api/3/search/jql, nextPageToken paging), ordered by `updated`
 *    ascending from the cursor: `updated >= "<cursor>"`, formatted in the person's Jira time zone
 *    (JQL dates are local, minute precision). The cursor advances after each page, so a run that hits
 *    its time budget resumes where it stopped (a follow-up job continues it). First run = backfill.
 *  - Issues whose `updated` matches the stored document are skipped (no re-embedding).
 *  - Deletions: webhooks (jira:issue_deleted) remove an issue at once; webhook hints and a daily
 *    id reconcile (every issue id per project) remove issues that were deleted or became invisible,
 *    and projects that disappeared.
 *  - Dynamic webhooks (POST /rest/api/3/webhook, 30-day expiry) are registered for the source's
 *    projects and refreshed by the scheduled syncs (atlassian-webhooks.ts).
 *
 * Access (atlassian-acl.ts): project → users with BROWSE_PROJECTS (GET /rest/api/3/user/permission/search);
 * if that is refused, the project's role actors (users + expanded groups) as an approximation; if both
 * fail, owner-only plus a warning on the run. Projects open to more people than the cap → `source`.
 * Issues with a security level → the users who can browse that issue (GET /rest/api/3/user/viewissue/search),
 * falling back to reporter + assignee + owner. Comments restricted to a role/group are not indexed.
 */
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import { HttpError } from "@/lib/retry";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess, type DocumentAccessInput } from "@/modules/sources/pipeline";
import {
  atlassianClientForSource,
  readAtlassianConfig,
  queryDate,
  OutOfTime,
  type AtlassianClient,
  type AtlassianDeps,
} from "./atlassian-client";
import {
  GroupMembers,
  readersOf,
  isWide,
  combineLayers,
  ownerOnly,
  accessFingerprint,
  recordAtlassianIdentity,
  maxAclUsers,
  isPerson,
  type AtlassianUser,
  type ReaderSet,
} from "./atlassian-acl";
import { adfToText } from "./atlassian-text";

export const JIRA_PROVIDER = "jira";
const RECONCILE_EVERY_MS = 24 * 3600_000;
const DEFAULT_BUDGET_MS = 200_000;
const PAGE_SIZE = 100;

export const jiraIssueId = (id: string | number) => `jira-issue-${id}`;
export const jiraProjectId = (id: string | number) => `jira-project-${id}`;

// ── State ────────────────────────────────────────────────────────────────────

export interface JiraCursor {
  version: 1;
  /** Newest `updated` fully processed (ISO). */
  since?: string;
  reconciledAt?: string;
  /** A first full backfill in progress (it doubles as a reconcile once it completes). */
  backfillStartedAt?: string;
  /** A reconcile in progress: the projects already checked. */
  reconcile?: { startedAt: string; done: string[] };
  /** Access fingerprint per project id. */
  projectAcl?: Record<string, string>;
}

export function readJiraCursor(value: unknown): JiraCursor {
  const v = value as Partial<JiraCursor> | null;
  if (v && v.version === 1) return { ...v, projectAcl: { ...(v.projectAcl ?? {}) } } as JiraCursor;
  return { version: 1 };
}

export interface JiraSyncHint {
  provider: "jira";
  issueIds?: string[];
  /** Project created/changed/deleted: refresh projects and reconcile. */
  projects?: boolean;
}

export function readJiraHint(value: unknown): JiraSyncHint | null {
  const v = value as Partial<JiraSyncHint> | null;
  return v && v.provider === "jira" ? (v as JiraSyncHint) : null;
}

export interface JiraSyncDeps extends AtlassianDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
  /** Register/refresh dynamic webhooks (default true outside tests that turn it off). */
  ensureWebhooks?: (client: AtlassianClient, sourceId: string, projectIds: string[]) => Promise<void>;
}

// ── API shapes ───────────────────────────────────────────────────────────────

interface JiraUserRef {
  accountId?: string;
  displayName?: string | null;
  emailAddress?: string | null;
  active?: boolean;
  accountType?: string;
}

export interface JiraComment {
  id: string;
  author?: JiraUserRef | null;
  body?: unknown;
  created?: string;
  updated?: string;
  visibility?: { type?: string; value?: string; identifier?: string } | null;
  jsdPublic?: boolean;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  projectTypeKey?: string;
  lead?: JiraUserRef | null;
  isPrivate?: boolean;
  projectCategory?: { name?: string } | null;
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    status?: { name?: string; statusCategory?: { name?: string } } | null;
    issuetype?: { name?: string } | null;
    priority?: { name?: string } | null;
    assignee?: JiraUserRef | null;
    reporter?: JiraUserRef | null;
    labels?: string[];
    components?: Array<{ name?: string }>;
    project?: { id: string; key: string; name?: string } | null;
    parent?: { id?: string; key?: string; fields?: { summary?: string; issuetype?: { name?: string } } } | null;
    security?: { id?: string; name?: string } | null;
    created?: string;
    updated: string;
    duedate?: string | null;
    resolution?: { name?: string } | null;
    comment?: { comments?: JiraComment[]; total?: number; maxResults?: number } | null;
    [custom: string]: unknown;
  };
}

interface SearchPage {
  issues?: JiraIssue[];
  nextPageToken?: string | null;
  isLast?: boolean;
}

export interface JiraFieldIds {
  sprint?: string;
  epicLink?: string;
}

const BASE_FIELDS = [
  "summary", "description", "status", "issuetype", "priority", "assignee", "reporter", "labels", "components",
  "project", "parent", "security", "created", "updated", "duedate", "resolution", "comment",
];

export function issueFields(ids: JiraFieldIds): string[] {
  return [...BASE_FIELDS, ...(ids.sprint ? [ids.sprint] : []), ...(ids.epicLink ? [ids.epicLink] : [])];
}

/** Sprint and (legacy) Epic Link are custom fields whose ids differ per site. */
export function findFieldIds(fields: Array<{ id?: string; name?: string; schema?: { custom?: string } }>): JiraFieldIds {
  const out: JiraFieldIds = {};
  for (const f of fields ?? []) {
    if (!f.id) continue;
    const custom = f.schema?.custom ?? "";
    if (!out.sprint && (custom === "com.pyxis.greenhopper.jira:gh-sprint" || f.name === "Sprint")) out.sprint = f.id;
    if (!out.epicLink && (custom === "com.pyxis.greenhopper.jira:gh-epic-link" || f.name === "Epic Link")) out.epicLink = f.id;
  }
  return out;
}

/** Jira timestamps look like 2026-11-30T10:05:00.000+0000; make the offset ISO so every runtime parses it. */
export function parseJiraDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

const day = (v?: string | null) => (v ? v.slice(0, 10) : "");

function sprintText(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const names = value
    .map(s => (typeof s === "object" && s ? `${(s as { name?: string }).name ?? ""}${(s as { state?: string }).state ? ` (${(s as { state?: string }).state})` : ""}` : typeof s === "string" ? (/name=([^,\]]+)/.exec(s)?.[1] ?? "") : ""))
    .filter(Boolean);
  return names.length ? names.join(", ") : null;
}

/** Comments restricted to a role or group (or internal service-desk notes) are not indexed. */
export function isPublicComment(c: JiraComment): boolean {
  return !c.visibility?.value && !c.visibility?.identifier;
}

export function jiraIssueText(issue: JiraIssue, comments: JiraComment[], fieldIds: JiraFieldIds = {}): string {
  const f = issue.fields;
  const labels = (f.labels ?? []).join(", ");
  const components = (f.components ?? []).map(c => c.name).filter(Boolean).join(", ");
  const sprint = fieldIds.sprint ? sprintText(f[fieldIds.sprint]) : null;
  const epicLink = fieldIds.epicLink && typeof f[fieldIds.epicLink] === "string" ? (f[fieldIds.epicLink] as string) : null;
  const parent = f.parent?.key
    ? `${f.parent.fields?.issuetype?.name === "Epic" ? "Epic" : "Parent"}: ${f.parent.key}${f.parent.fields?.summary ? ` ${f.parent.fields.summary}` : ""}`
    : null;
  const commentLines = comments
    .filter(c => isPublicComment(c))
    .map(c => ({ c, text: adfToText(c.body) }))
    .filter(x => x.text)
    .sort((a, b) => (a.c.created ?? "").localeCompare(b.c.created ?? ""))
    .map(({ c, text }) => `[${day(c.created)}] ${c.author?.displayName ?? "Unknown"}: ${text}`);
  return [
    `Issue: ${issue.key}`,
    `Title: ${f.summary ?? ""}`,
    `Type: ${f.issuetype?.name ?? "Unknown"}${f.priority?.name ? ` · Priority: ${f.priority.name}` : ""}`,
    `Status: ${f.status?.name ?? "Unknown"}${f.status?.statusCategory?.name ? ` (${f.status.statusCategory.name})` : ""}${f.resolution?.name ? ` · Resolution: ${f.resolution.name}` : ""}`,
    f.project ? `Project: ${f.project.name ?? f.project.key} (${f.project.key})` : null,
    `Assignee: ${f.assignee?.displayName ?? "Unassigned"}`,
    f.reporter?.displayName ? `Reporter: ${f.reporter.displayName}` : null,
    labels ? `Labels: ${labels}` : null,
    components ? `Components: ${components}` : null,
    sprint ? `Sprint: ${sprint}` : null,
    parent,
    epicLink && !parent ? `Epic: ${epicLink}` : null,
    f.duedate ? `Due: ${f.duedate}` : null,
    `Created: ${day(f.created)} · Updated: ${day(f.updated)}`,
    "",
    "Description:",
    adfToText(f.description) || "No description provided.",
    "",
    commentLines.length ? `Comments (${commentLines.length}):\n${commentLines.join("\n")}` : "Comments: None",
  ]
    .filter(l => l !== null)
    .join("\n");
}

export function jiraProjectText(p: JiraProject): string {
  return [
    `Jira project: ${p.name} (${p.key})`,
    p.projectTypeKey ? `Type: ${p.projectTypeKey}` : null,
    p.projectCategory?.name ? `Category: ${p.projectCategory.name}` : null,
    p.lead?.displayName ? `Lead: ${p.lead.displayName}` : null,
    "",
    p.description?.trim() || "No description.",
  ]
    .filter(l => l !== null)
    .join("\n");
}

// ── Access ───────────────────────────────────────────────────────────────────

type ProjectAccess = { access: DocumentAccessInput; warning?: string };

async function pagedUsers(client: AtlassianClient, path: string, query: Record<string, string>, limit: number): Promise<AtlassianUser[]> {
  const out: AtlassianUser[] = [];
  const pageSize = 1000;
  for (let startAt = 0; ; startAt += pageSize) {
    const page = await client.json<JiraUserRef[]>(path, { query: { ...query, startAt, maxResults: pageSize } });
    const list = Array.isArray(page) ? page : [];
    for (const u of list) if (isPerson(u as AtlassianUser)) out.push({ accountId: u.accountId!, email: u.emailAddress ?? null, displayName: u.displayName, active: u.active, accountType: u.accountType });
    if (list.length < pageSize || out.length > limit) break;
  }
  return out;
}

export async function jiraGroupMembers(client: AtlassianClient, groupId: string, max: number): Promise<AtlassianUser[] | null> {
  const out: AtlassianUser[] = [];
  for (let startAt = 0; ; ) {
    const page = await client.json<{ values?: JiraUserRef[]; isLast?: boolean; total?: number; maxResults?: number }>("/rest/api/3/group/member", {
      query: { groupId, startAt, maxResults: 50, includeInactiveUsers: false },
    });
    if ((page.total ?? 0) > max) return null;
    const values = page.values ?? [];
    for (const u of values) if (isPerson(u as AtlassianUser)) out.push({ accountId: u.accountId!, email: u.emailAddress ?? null, displayName: u.displayName, active: u.active, accountType: u.accountType });
    if (out.length > max) return null;
    if (page.isLast !== false || values.length === 0) break;
    startAt += values.length;
  }
  return out;
}

export class JiraAccess {
  private projects = new Map<string, Promise<ProjectAccess>>();
  readonly warnings = new Set<string>();
  readonly groups: GroupMembers;
  constructor(private client: AtlassianClient, private ownerAccountId: string | null, private max = maxAclUsers()) {
    this.groups = new GroupMembers((groupId, limit) => jiraGroupMembers(client, groupId, limit), max);
  }

  /** Who can browse the project, or null when it is company-wide. */
  private async projectReaders(project: { id: string; key: string }): Promise<ReaderSet | null> {
    try {
      const users = await pagedUsers(this.client, "/rest/api/3/user/permission/search", { permissions: "BROWSE_PROJECTS", projectKey: project.key }, this.max);
      const readers = await readersOf({ users }, this.groups);
      return isWide(readers, this.max) ? null : readers;
    } catch (err) {
      if (!(err instanceof HttpError) || err.status >= 500 || err.status === 429) throw err;
    }
    // Approximation: the project's role actors (needs project admin; see learning/40-atlassian.md).
    const roles = await this.client.json<Record<string, string>>(`/rest/api/3/project/${encodeURIComponent(project.key)}/role`);
    const users: AtlassianUser[] = [];
    const groupIds: string[] = [];
    for (const url of Object.values(roles ?? {})) {
      const roleId = /\/role\/(\d+)/.exec(String(url))?.[1];
      if (!roleId) continue;
      const role = await this.client.json<{ actors?: Array<{ actorUser?: { accountId?: string }; actorGroup?: { groupId?: string } }> }>(
        `/rest/api/3/project/${encodeURIComponent(project.key)}/role/${roleId}`
      );
      for (const a of role.actors ?? []) {
        if (a.actorUser?.accountId) users.push({ accountId: a.actorUser.accountId });
        if (a.actorGroup?.groupId) groupIds.push(a.actorGroup.groupId);
      }
    }
    const readers = await readersOf({ users, groupIds }, this.groups);
    return isWide(readers, this.max) ? null : readers;
  }

  forProject(project: { id: string; key: string }): Promise<ProjectAccess> {
    let pending = this.projects.get(project.id);
    if (!pending) {
      pending = this.projectReaders(project)
        .then(readers => ({ access: readers ? combineLayers([readers], this.ownerAccountId) : ({ mode: "source" } as DocumentAccessInput) }))
        .catch(err => {
          // Only a refusal (4xx) degrades to owner-only; outages and revoked tokens fail the run.
          if (!(err instanceof HttpError) || err.status >= 500 || err.status === 429) throw err;
          const warning = `Noviant couldn't read who can browse Jira project ${project.key}; its issues are visible only to you in Noviant until it can (grant "Browse users and groups" or reconnect).`;
          this.warnings.add(warning);
          return { access: ownerOnly(this.ownerAccountId), warning };
        });
      this.projects.set(project.id, pending);
    }
    return pending;
  }

  /** Issue with a security level: the users who can browse that issue, else reporter + assignee + owner. */
  async forSecuredIssue(issue: JiraIssue): Promise<DocumentAccessInput> {
    try {
      const users = await pagedUsers(this.client, "/rest/api/3/user/viewissue/search", { issueKey: issue.key }, this.max);
      // Narrow, never wide: cap the list instead of opening the issue up.
      return combineLayers([{ users: new Map(users.slice(0, this.max).map(u => [u.accountId, u])), groups: [], unexpandedGroups: [] }], this.ownerAccountId);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status >= 500 || err.status === 429) throw err;
      const users = [issue.fields.reporter, issue.fields.assignee].filter(isPersonRef).map(u => ({ accountId: u.accountId!, email: u.emailAddress ?? null }));
      return combineLayers([{ users: new Map(users.map(u => [u.accountId, u])), groups: [], unexpandedGroups: [] }], this.ownerAccountId);
    }
  }
}

function isPersonRef(u: JiraUserRef | null | undefined): u is JiraUserRef {
  return Boolean(u?.accountId);
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncJira(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runJiraSync(sourceId, ctx);
}

interface Existing {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  metadata: unknown;
}

async function allProjects(client: AtlassianClient): Promise<JiraProject[]> {
  const out: JiraProject[] = [];
  for (let startAt = 0; ; ) {
    const page = await client.json<{ values?: JiraProject[]; isLast?: boolean }>("/rest/api/3/project/search", {
      query: { startAt, maxResults: 50, expand: "description,lead" },
    });
    const values = page.values ?? [];
    out.push(...values);
    if (page.isLast !== false || values.length === 0) break;
    startAt += values.length;
  }
  return out;
}

export async function searchJira(client: AtlassianClient, jql: string, fields: string[], nextPageToken?: string | null, maxResults = PAGE_SIZE): Promise<SearchPage> {
  return client.json<SearchPage>("/rest/api/3/search/jql", {
    method: "POST",
    body: { jql, fields, maxResults, ...(nextPageToken ? { nextPageToken } : {}) },
  });
}

export async function runJiraSync(sourceId: string, ctx: ConnectorSyncContext, deps: JiraSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;

  const client = await atlassianClientForSource(source.id, deps);
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const checkTime = () => {
    if (Date.now() > deadline) throw new OutOfTime();
  };
  const cursor = readJiraCursor(source.syncCursor);
  const hint = readJiraHint(ctx.hint);
  const { runId } = ctx;
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  // Who is connected (identity for ACL matching) and their time zone (JQL dates are local).
  const me = await client.json<{ accountId: string; emailAddress?: string | null; timeZone?: string | null }>("/rest/api/3/myself");
  await recordAtlassianIdentity(source.userId, me.accountId, me.emailAddress);
  const ownerAccountId = me.accountId || readAtlassianConfig(source.config).atlassianAccountId || null;

  const fieldIds = findFieldIds(await client.json<Array<{ id?: string; name?: string; schema?: { custom?: string } }>>("/rest/api/3/field").catch(() => []));
  const fields = issueFields(fieldIds);
  const projects = await allProjects(client);
  const projectById = new Map(projects.map(p => [p.id, p]));
  const access = new JiraAccess(client, ownerAccountId);

  const existing = new Map<string, Existing>(
    (
      await prisma.document.findMany({
        where: { sourceId: source.id },
        select: { id: true, externalId: true, sourceUpdatedAt: true, indexStatus: true, metadata: true },
      })
    ).map(d => [d.externalId, d])
  );
  const fresh = (externalId: string, updated: Date | null) => {
    const d = existing.get(externalId);
    return Boolean(updated && d && d.indexStatus === "indexed" && d.sourceUpdatedAt && d.sourceUpdatedAt.getTime() === updated.getTime());
  };
  const remove = async (externalIds: string[]) => {
    const present = externalIds.filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };

  const projectAccess = async (projectId: string | undefined, projectKey: string | undefined) => {
    if (!projectId || !projectKey) return ownerOnly(ownerAccountId);
    return (await access.forProject({ id: projectId, key: projectKey })).access;
  };

  // ── Projects: documents, and access changes re-applied to their issues ──
  const syncProjects = async () => {
    cursor.projectAcl ??= {};
    for (const p of projects) {
      checkTime();
      const a = await projectAccess(p.id, p.key);
      const key = accessFingerprint(a);
      if (cursor.projectAcl[p.id] && cursor.projectAcl[p.id] !== key) {
        for (const doc of existing.values()) {
          const meta = doc.metadata as { projectId?: string; securityLevelId?: string | null } | null;
          if (meta?.projectId === p.id && !meta.securityLevelId) await applyDocumentAccess(prisma, doc.id, a);
        }
      }
      cursor.projectAcl[p.id] = key;
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: jiraProjectId(p.id),
        title: `Jira project: ${p.name} (${p.key})`,
        url: client.siteUrl ? `${client.siteUrl}/browse/${p.key}` : null,
        fileType: "jira_project",
        content: jiraProjectText(p),
        access: a,
        metadata: { ...scopeMetadata(JIRA_PROVIDER, []), projectId: p.id, projectKey: p.key },
      });
      existing.delete(jiraProjectId(p.id)); // not a removal candidate below
    }
    await saveCursor();
  };

  const handleIssue = async (issue: JiraIssue, force: boolean) => {
    const externalId = jiraIssueId(issue.id);
    const updated = parseJiraDate(issue.fields.updated);
    if (!force && fresh(externalId, updated)) return;
    let comments = issue.fields.comment?.comments ?? [];
    const total = issue.fields.comment?.total ?? comments.length;
    if (total > comments.length) {
      comments = [];
      for (let startAt = 0; ; ) {
        checkTime();
        const page = await client.json<{ comments?: JiraComment[]; total?: number }>(`/rest/api/3/issue/${issue.id}/comment`, {
          query: { startAt, maxResults: 100, orderBy: "created" },
        });
        const list = page.comments ?? [];
        comments.push(...list);
        startAt += list.length;
        if (list.length === 0 || startAt >= (page.total ?? 0)) break;
      }
    }
    const project = issue.fields.project ?? undefined;
    const security = issue.fields.security?.id ? issue.fields.security : null;
    const docAccess = security ? await access.forSecuredIssue(issue) : await projectAccess(project?.id, project?.key ?? projectById.get(project?.id ?? "")?.key);
    await upsertDocument({
      runId,
      sourceId: source.id,
      externalId,
      title: `${issue.key}: ${issue.fields.summary ?? ""}`.trim(),
      url: client.siteUrl ? `${client.siteUrl}/browse/${issue.key}` : null,
      fileType: "jira_issue",
      content: jiraIssueText(issue, comments, fieldIds),
      sourceUpdatedAt: updated,
      access: docAccess,
      metadata: {
        ...scopeMetadata(JIRA_PROVIDER, []),
        projectId: project?.id ?? null,
        projectKey: project?.key ?? null,
        issueKey: issue.key,
        securityLevelId: security?.id ?? null,
      },
    });
    existing.set(externalId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", metadata: { projectId: project?.id ?? null } });
  };

  let paused = false;
  try {
    await syncProjects();

    // Hinted issues (webhooks) first, even if they look current; missing ones are gone.
    const hinted = [...new Set((hint?.issueIds ?? []).map(String).filter(id => /^\d+$/.test(id)))];
    for (let i = 0; i < hinted.length; i += 50) {
      checkTime();
      const ids = hinted.slice(i, i + 50);
      const page = await searchJira(client, `id IN (${ids.join(",")})`, fields, null, 50);
      const found = new Set<string>();
      for (const issue of page.issues ?? []) {
        found.add(issue.id);
        await handleIssue(issue, true);
      }
      await remove(ids.filter(id => !found.has(id)).map(jiraIssueId));
    }

    // Incremental pass, oldest change first; the cursor advances page by page. A first backfill
    // lists everything, so once it completes it counts as a reconcile.
    if (!cursor.since && !cursor.reconciledAt && !cursor.backfillStartedAt) cursor.backfillStartedAt = new Date().toISOString();
    let nextPageToken: string | null | undefined = null;
    const jql = `updated >= "${queryDate(cursor.since, me.timeZone)}" ORDER BY updated ASC`;
    for (;;) {
      checkTime();
      const page = await searchJira(client, jql, fields, nextPageToken);
      let max = cursor.since;
      for (const issue of page.issues ?? []) {
        checkTime();
        await handleIssue(issue, false);
        const u = parseJiraDate(issue.fields.updated)?.toISOString();
        if (u && (!max || u > max)) max = u;
      }
      cursor.since = max;
      await saveCursor();
      nextPageToken = page.nextPageToken;
      if (page.isLast !== false || !nextPageToken || (page.issues ?? []).length === 0) break;
    }
    if (cursor.backfillStartedAt) {
      cursor.reconciledAt = cursor.backfillStartedAt;
      delete cursor.backfillStartedAt;
      await saveCursor();
    }

    // Daily reconcile, one project at a time (resumable across runs): every live issue id;
    // documents of that project not listed are deleted or no longer visible.
    const reconcileDue =
      ctx.trigger !== "webhook" &&
      (Boolean(cursor.reconcile) || hint?.projects || !cursor.reconciledAt || Date.now() - Date.parse(cursor.reconciledAt) > RECONCILE_EVERY_MS || ctx.trigger === "manual");
    if (reconcileDue) {
      const rec = (cursor.reconcile ??= { startedAt: new Date().toISOString(), done: [] });
      const projectOf = (d: Existing) => (d.metadata as { projectId?: string | null } | null)?.projectId ?? null;
      for (const p of projects) {
        if (rec.done.includes(p.id)) continue;
        const live = new Set<string>();
        let token: string | null | undefined = null;
        for (;;) {
          checkTime();
          const page = await searchJira(client, `project = ${p.id} ORDER BY created ASC`, ["updated"], token, 1000);
          for (const issue of page.issues ?? []) live.add(jiraIssueId(issue.id));
          token = page.nextPageToken;
          if (page.isLast !== false || !token || (page.issues ?? []).length === 0) break;
        }
        // Documents written in this run (id "") were just seen.
        await remove([...existing].filter(([key, d]) => d.id && key.startsWith("jira-issue-") && projectOf(d) === p.id && !live.has(key)).map(([key]) => key));
        rec.done.push(p.id);
        await saveCursor();
      }
      // Projects that are gone (or no longer visible): their documents and issues.
      const projectIds = new Set(projects.map(p => p.id));
      await remove(
        [...existing]
          .filter(([key, d]) => d.id && ((key.startsWith("jira-project-") && !projectIds.has(key.slice("jira-project-".length))) || (key.startsWith("jira-issue-") && !projectIds.has(projectOf(d) ?? ""))))
          .map(([key]) => key)
      );
      cursor.reconciledAt = rec.startedAt;
      delete cursor.reconcile;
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

  // Webhooks are best effort: polling keeps working without them.
  if (ctx.trigger !== "webhook") {
    const ensure = deps.ensureWebhooks ?? (async (c: AtlassianClient, id: string, ids: string[]) => (await import("./atlassian-webhooks")).ensureJiraWebhooks(c, id, ids));
    await ensure(client, source.id, projects.map(p => p.id)).catch(err =>
      console.warn("[Jira] Webhook registration failed:", err instanceof Error ? err.message : err)
    );
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[Jira] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Jira: this run stopped at its time limit and the sync continues automatically." };
  }
  if (access.warnings.size > 0) return { status: "partial", error: [...access.warnings].slice(0, 3).join(" ") };
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleAtlassianContinuation } = await import("@/lib/jobs/register/atlassian");
  await scheduleAtlassianContinuation(source);
}

/**
 * GitHub connector (CON-02, CON-05, CON-06, CON-09, CON-13).
 *
 * What it indexes, per repository (every repo the token sees, or the ones picked in the source's
 * settings, `config.selectedRepos`):
 *  - README and docs markdown on the default branch (github-content.ts decides which files, size-capped);
 *  - issues with their comments, pull requests with description, comments, reviews and review comments;
 *  - discussions with comments and replies (GraphQL);
 *  - releases.
 *
 * Sync model (cursors in Source.syncCursor, see GitHubCursor):
 *  - Issues + PRs: `GET /repos/{o}/{r}/issues?sort=updated&direction=asc&since=<cursor>`, checkpointed
 *    after every item, so the first backfill and every later incremental run resume where they stopped.
 *    Items whose updated_at matches the stored document are skipped without fetching comments.
 *  - Discussions: newest-updated first until the stored time; releases: first page (all on reconcile);
 *    docs: the git tree, skipped when its sha is unchanged, blobs fetched only when a file's sha changed.
 *  - Deletions: a daily "reconcile" lists every issue/PR/discussion/release id (cheap, no comments) and
 *    deletes documents that no longer exist; files are diffed against the tree every time it changes;
 *    repos dropped from the selection (or deleted / no longer accessible) lose all their documents.
 *    Webhooks delete single items at once (app/api/webhooks/github).
 *  - Each run has a time budget; when it runs out the cursors are saved and a continuation is queued.
 *
 * Access (github-acl.ts): public repos → `source`; private/internal → `restricted` to collaborators.
 * Retries and rate limits: github-client.ts.
 */
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { errorStatus } from "@/lib/retry";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import {
  upsertDocument,
  deleteDocuments,
  applyDocumentAccess,
  contentHashOf,
  truncateError,
  type DocumentAccessInput,
  type UpsertDocumentInput,
} from "@/modules/sources/pipeline";
import {
  createGitHubClient,
  githubGraphql,
  isAuthError,
  isGoneError,
  parseOAuthScopes,
  canManageRepoHooks,
  type GitHubClient,
  type GitHubClientOptions,
} from "./github-client";
import { GitHubAccessResolver, accessKey, githubLoginId, GITHUB_PROVIDER } from "./github-acl";
import {
  repoPrefix,
  issueExternalId,
  prExternalId,
  discussionExternalId,
  releaseExternalId,
  fileExternalId,
  isLegacyExternalId,
  isReadmePath,
  selectDocFiles,
  issueText,
  pullText,
  discussionText,
  releaseText,
  releaseTitle,
  type IssueLike,
  type DiscussionLike,
  type ReleaseLike,
  type CommentLike,
} from "./github-content";
import { readGitHubHint, githubWebhookUrl, GITHUB_WEBHOOK_EVENTS, type GitHubRepoHint } from "./github-webhooks";

export const REVOKED_MESSAGE = "GitHub access was revoked or has expired. Reconnect GitHub from Sources.";
/** How often each repository gets a full id listing to find deleted items. */
const RECONCILE_EVERY_MS = 24 * 3600_000;
/** Time one run may spend before saving its place and queueing a continuation. */
const DEFAULT_BUDGET_MS = 200_000;
/** Retry auto-creating a repository webhook this often after a failure. */
const HOOK_RETRY_MS = 7 * 24 * 3600_000;

// ── State ────────────────────────────────────────────────────────────────────

export interface RepoCursor {
  fullName: string;
  /** Issues/PRs: updated_at checkpoint of the ascending pass. */
  issuesSince?: string;
  /** The issues/PR pass reached the end at least once. */
  backfilled?: boolean;
  discussionsSince?: string;
  /** Root tree sha of the default branch when docs were last read. */
  treeSha?: string;
  reconciledAt?: string;
  /** Fingerprint of the repository's access list (re-applied to every document when it changes). */
  aclKey?: string;
  lastRunAt?: string;
  hookId?: number;
  hookCheckedAt?: string;
  hookError?: string;
}

export interface GitHubCursor {
  version: 2;
  repos: Record<string, RepoCursor>;
  /** Pre-Wave-2 documents (other id format) were removed after every repo was re-indexed. */
  legacyPurged?: boolean;
}

export interface GitHubSourceConfig {
  login?: string;
  selectedRepos?: string[];
  webhookSecret?: string;
  autoWebhooks?: boolean;
  scopes?: string[];
  [key: string]: unknown;
}

export function readGitHubCursor(value: unknown): GitHubCursor {
  const v = value as Partial<GitHubCursor> | null;
  if (v && v.version === 2 && v.repos && typeof v.repos === "object") return { ...v, repos: { ...v.repos } } as GitHubCursor;
  return { version: 2, repos: {} };
}

interface RepoInfo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  visibility?: string;
  owner: { login: string };
  default_branch?: string;
  html_url: string;
  has_issues?: boolean;
  has_discussions?: boolean;
  archived?: boolean;
}

interface ExistingDoc {
  id: string;
  sourceUpdatedAt: Date | null;
  contentHash: string | null;
  indexStatus: string;
  metadata: unknown;
}

export interface GitHubSyncDeps extends GitHubClientOptions {
  /** Time budget for one run (default CONNECTOR_SYNC_BUDGET_MS or 200 s). */
  budgetMs?: number;
  /** Queue the next run after a budget stop (default: the github-linear.continue_sync job). */
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

class OutOfTime extends Error {}

// ── Identity ─────────────────────────────────────────────────────────────────

/** Map the connecting Noviant user to their GitHub login (how restricted documents find them). */
export async function recordGitHubIdentity(userId: string, login: string, email?: string | null): Promise<void> {
  const externalId = githubLoginId(login);
  if (!externalId) return;
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider: GITHUB_PROVIDER, externalId } },
    create: { userId, provider: GITHUB_PROVIDER, externalId, email: email?.toLowerCase() ?? null },
    update: { userId, ...(email ? { email: email.toLowerCase() } : {}) },
  });
}

// ── Entry point ──────────────────────────────────────────────────────────────

export async function syncGitHub(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runGitHubSync(sourceId, ctx);
}

export async function runGitHubSync(
  sourceId: string,
  ctx: ConnectorSyncContext,
  deps: GitHubSyncDeps = {}
): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, accessToken: true, config: true, syncCursor: true },
  });
  if (!source) return;
  if (!source.accessToken) throw new Error("This GitHub source has no access token. Reconnect GitHub from Sources.");

  const octokit = createGitHubClient(decrypt(source.accessToken), deps);
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const config = (source.config ?? {}) as GitHubSourceConfig;
  const cursor = readGitHubCursor(source.syncCursor);
  const hint = readGitHubHint(ctx.hint);
  const hintOnly = ctx.trigger === "webhook" && hint !== null;

  let viewerLogin: string;
  let scopes: string[];
  try {
    const me = await octokit.rest.users.getAuthenticated();
    viewerLogin = me.data.login;
    scopes = parseOAuthScopes(me.headers["x-oauth-scopes"] as string | undefined);
  } catch (err) {
    if (isAuthError(err)) throw new Error(REVOKED_MESSAGE);
    throw err;
  }
  await recordGitHubIdentity(source.userId, viewerLogin);

  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  // ── Which repositories ──
  const { repos, unavailable, complete } = hintOnly
    ? await hintedRepos(octokit, Object.entries(hint!.repos), config)
    : await targetRepos(octokit, config);

  // Repositories no longer in scope (deselected, deleted, access lost) lose their documents.
  if (!hintOnly && complete) {
    const keep = new Set(repos.map(r => String(r.id)));
    for (const [id, rc] of Object.entries(cursor.repos)) {
      if (keep.has(id) || unavailable.has(rc.fullName.toLowerCase())) continue;
      await deleteRepoDocuments(source.id, id, ctx.runId);
      if (rc.hookId) await octokit.rest.repos.deleteWebhook({ owner: rc.fullName.split("/")[0], repo: rc.fullName.split("/")[1], hook_id: rc.hookId }).catch(() => undefined);
      delete cursor.repos[id];
    }
    await saveCursor();
  }

  const hinted = new Set(Object.keys(hint?.repos ?? {}));
  const ordered = [...repos].sort((a, b) => {
    const ha = hinted.has(String(a.id)) ? 0 : 1;
    const hb = hinted.has(String(b.id)) ? 0 : 1;
    if (ha !== hb) return ha - hb;
    return (cursor.repos[String(a.id)]?.lastRunAt ?? "").localeCompare(cursor.repos[String(b.id)]?.lastRunAt ?? "");
  });

  const resolver = new GitHubAccessResolver(octokit, viewerLogin);
  const errors: string[] = [];
  let paused = false;
  let finished = 0;

  for (const repo of ordered) {
    if (Date.now() > deadline) {
      paused = true;
      break;
    }
    const id = String(repo.id);
    const rc = (cursor.repos[id] ??= { fullName: repo.full_name });
    rc.fullName = repo.full_name;
    try {
      const done = await syncRepo({
        octokit,
        sourceId: source.id,
        runId: ctx.runId,
        trigger: ctx.trigger,
        repo,
        rc,
        hint: hint?.repos[id] ?? null,
        hintOnly,
        resolver,
        deadline,
        saveCursor,
        sleep: deps.sleep,
        hooks: canManageRepoHooks(scopes) && config.autoWebhooks !== false && Boolean(config.webhookSecret)
          ? { secret: decrypt(config.webhookSecret!), url: githubWebhookUrl(source.id) }
          : null,
      });
      if (done) finished++;
      else paused = true;
    } catch (err) {
      if (isAuthError(err)) throw new Error(REVOKED_MESSAGE);
      if (errorStatus(err) === 429) {
        await saveCursor();
        throw err; // transient: the queue retries the run later, cursors kept
      }
      if (isGoneError(err)) {
        // Deleted or access lost between listing and reading.
        await deleteRepoDocuments(source.id, id, ctx.runId);
        delete cursor.repos[id];
      } else {
        errors.push(`${repo.full_name}: ${truncateError(err instanceof Error ? err.message : String(err))}`);
      }
    }
    if (cursor.repos[id]) cursor.repos[id].lastRunAt = new Date().toISOString();
    await saveCursor();
    if (paused) break;
  }

  // Old-format documents go once every repository has been re-indexed with the new ids.
  if (!hintOnly && complete && !paused && errors.length === 0 && !cursor.legacyPurged) {
    const allBackfilled = repos.every(r => cursor.repos[String(r.id)]?.backfilled);
    if (allBackfilled) {
      const legacy = await prisma.document.findMany({
        where: { sourceId: source.id, NOT: { externalId: { startsWith: "gh:" } } },
        select: { externalId: true },
      });
      await deleteDocuments({ runId: ctx.runId, sourceId: source.id, externalIds: legacy.map(d => d.externalId).filter(isLegacyExternalId) });
      cursor.legacyPurged = true;
      await saveCursor();
    }
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[GitHub] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return {
      status: "partial",
      error: `Still indexing: ${finished} of ${ordered.length} repositories are up to date. The sync continues automatically.`,
    };
  }
  if (errors.length > 0) {
    return { status: "partial", error: `Could not sync ${errors.length} repositor${errors.length === 1 ? "y" : "ies"}: ${errors.slice(0, 3).join("; ")}` };
  }
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleSyncContinuation } = await import("@/lib/jobs/register/github-linear");
  await scheduleSyncContinuation(source);
}

// ── Repository listing ───────────────────────────────────────────────────────

interface RepoListing {
  repos: RepoInfo[];
  /** Lower-cased names we could not read this run for a temporary reason (keep their documents). */
  unavailable: Set<string>;
  /** The listing is authoritative (safe to drop repos that are missing from it). */
  complete: boolean;
}

async function targetRepos(octokit: GitHubClient, config: GitHubSourceConfig): Promise<RepoListing> {
  const selected = Array.isArray(config.selectedRepos) ? config.selectedRepos.filter(s => typeof s === "string" && s.includes("/")) : [];
  if (selected.length === 0) {
    const repos = (await octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, {
      per_page: 100,
      affiliation: "owner,collaborator,organization_member",
      sort: "full_name",
    })) as RepoInfo[];
    return { repos, unavailable: new Set(), complete: true };
  }
  return readRepos(octokit, selected);
}

async function hintedRepos(octokit: GitHubClient, entries: Array<[string, GitHubRepoHint]>, config: GitHubSourceConfig): Promise<RepoListing> {
  const names = entries.map(([, h]) => h.fullName).filter((n): n is string => typeof n === "string" && n.includes("/"));
  const selected = Array.isArray(config.selectedRepos) ? config.selectedRepos.map(s => String(s).toLowerCase()) : [];
  const inScope = selected.length === 0 ? names : names.filter(n => selected.includes(n.toLowerCase()));
  const listing = await readRepos(octokit, inScope);
  return { ...listing, complete: false };
}

async function readRepos(octokit: GitHubClient, names: string[]): Promise<RepoListing> {
  const repos: RepoInfo[] = [];
  const unavailable = new Set<string>();
  for (const fullName of names) {
    const [owner, repo] = fullName.split("/");
    try {
      const { data } = await octokit.rest.repos.get({ owner, repo });
      repos.push(data as RepoInfo);
    } catch (err) {
      if (isAuthError(err)) throw new Error(REVOKED_MESSAGE);
      // 404/403: deleted or we lost access → out of scope (its documents go). Anything else: keep them.
      if (!isGoneError(err) && errorStatus(err) !== 403) unavailable.add(fullName.toLowerCase());
    }
  }
  return { repos, unavailable, complete: true };
}

async function deleteRepoDocuments(sourceId: string, repoId: string, runId: string): Promise<number> {
  const docs = await prisma.document.findMany({
    where: { sourceId, externalId: { startsWith: repoPrefix(repoId) } },
    select: { externalId: true },
  });
  return deleteDocuments({ runId, sourceId, externalIds: docs.map(d => d.externalId) });
}

// ── One repository ───────────────────────────────────────────────────────────

interface RepoSyncInput {
  octokit: GitHubClient;
  sourceId: string;
  runId: string;
  trigger: ConnectorSyncContext["trigger"];
  repo: RepoInfo;
  rc: RepoCursor;
  hint: GitHubRepoHint | null;
  hintOnly: boolean;
  resolver: GitHubAccessResolver;
  deadline: number;
  saveCursor: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  hooks: { secret: string; url: string } | null;
}

/** Returns false when the time budget ran out before the repository was finished. */
async function syncRepo(input: RepoSyncInput): Promise<boolean> {
  const { octokit, sourceId, runId, repo, rc, hint } = input;
  const owner = repo.owner.login;
  const name = repo.name;
  const prefix = repoPrefix(repo.id);
  const checkTime = () => {
    if (Date.now() > input.deadline) throw new OutOfTime();
  };

  const existing = new Map<string, ExistingDoc>(
    (
      await prisma.document.findMany({
        where: { sourceId, externalId: { startsWith: prefix } },
        select: { id: true, externalId: true, sourceUpdatedAt: true, contentHash: true, indexStatus: true, metadata: true },
      })
    ).map(d => [d.externalId, d])
  );

  // ── Access: refresh every document when the repository's sharing changed ──
  const access = await input.resolver.accessFor(repo);
  const key = accessKey(access);
  if (rc.aclKey !== key) {
    for (const doc of existing.values()) await applyDocumentAccess(prisma, doc.id, access);
    rc.aclKey = key;
  }

  const metadataFor = (extra: Record<string, unknown>) => ({
    ...scopeMetadata("github", [{ type: "repo", id: repo.full_name, name: repo.full_name }]),
    repoId: repo.id,
    ...extra,
  });
  const write = (doc: Omit<UpsertDocumentInput, "runId" | "sourceId" | "access">) =>
    upsertDocument({ ...doc, runId, sourceId, access });
  const fresh = (externalId: string, updatedAt: string | null | undefined) => {
    const d = existing.get(externalId);
    return Boolean(
      d && updatedAt && d.indexStatus === "indexed" && d.sourceUpdatedAt && d.sourceUpdatedAt.getTime() === new Date(updatedAt).getTime()
    );
  };
  const unchangedHash = (externalId: string, title: string, content: string) => {
    const d = existing.get(externalId);
    return Boolean(d && d.indexStatus === "indexed" && d.contentHash === contentHashOf({ title, content }));
  };

  // ── Issues and pull requests ──
  const indexIssue = async (issue: IssueLike & { comments?: number }) => {
    const comments = (issue.comments ?? 0) > 0
      ? ((await octokit.paginate(octokit.rest.issues.listComments, { owner, repo: name, issue_number: issue.number, per_page: 100 })) as CommentLike[])
      : [];
    await write({
      externalId: issueExternalId(repo.id, issue.number),
      title: `Issue #${issue.number}: ${issue.title} (${repo.full_name})`,
      url: issue.html_url ?? null,
      fileType: "github_issue",
      content: issueText(repo.full_name, issue, comments),
      sourceUpdatedAt: new Date(issue.updated_at),
      metadata: metadataFor({ kind: "issue", number: issue.number, state: issue.state }),
    });
  };

  const indexPull = async (number: number) => {
    const { data: pr } = await octokit.rest.pulls.get({ owner, repo: name, pull_number: number });
    const [comments, reviewComments, reviews] = await Promise.all([
      pr.comments > 0
        ? octokit.paginate(octokit.rest.issues.listComments, { owner, repo: name, issue_number: number, per_page: 100 })
        : Promise.resolve([]),
      pr.review_comments > 0
        ? octokit.paginate(octokit.rest.pulls.listReviewComments, { owner, repo: name, pull_number: number, per_page: 100 })
        : Promise.resolve([]),
      octokit.paginate(octokit.rest.pulls.listReviews, { owner, repo: name, pull_number: number, per_page: 100 }),
    ]);
    await write({
      externalId: prExternalId(repo.id, number),
      title: `PR #${number}: ${pr.title} (${repo.full_name})`,
      url: pr.html_url,
      fileType: "github_pr",
      content: pullText(repo.full_name, pr as never, comments as CommentLike[], reviewComments as CommentLike[], reviews as never),
      sourceUpdatedAt: new Date(pr.updated_at),
      metadata: metadataFor({ kind: "pr", number, state: pr.merged_at ? "merged" : pr.state }),
    });
  };

  const handleItem = async (item: IssueLike & { pull_request?: unknown; comments?: number }, force: boolean) => {
    const isPr = Boolean(item.pull_request);
    const externalId = isPr ? prExternalId(repo.id, item.number) : issueExternalId(repo.id, item.number);
    if (!force && fresh(externalId, item.updated_at)) return;
    if (isPr) await indexPull(item.number);
    else await indexIssue(item);
  };

  try {
    // Hinted items first (from webhooks): fetched by number even if their timestamps look current.
    for (const n of new Set([...(hint?.issues ?? []), ...(hint?.prs ?? [])])) {
      checkTime();
      try {
        const { data } = await octokit.rest.issues.get({ owner, repo: name, issue_number: n });
        await handleItem(data as never, true);
      } catch (err) {
        if (!isGoneError(err)) throw err;
        await deleteDocuments({ runId, sourceId, externalIds: [issueExternalId(repo.id, n), prExternalId(repo.id, n)] });
      }
    }
    for (const n of hint?.discussions ?? []) {
      checkTime();
      const d = await fetchDiscussion(octokit, owner, name, n, input.sleep).catch(err => {
        if (isGoneError(err)) return null;
        throw err;
      });
      if (d) await indexDiscussion(d);
      else await deleteDocuments({ runId, sourceId, externalIds: [discussionExternalId(repo.id, n)] });
    }
    for (const id of hint?.releases ?? []) {
      checkTime();
      try {
        const { data } = await octokit.rest.repos.getRelease({ owner, repo: name, release_id: id });
        if (data.draft) await deleteDocuments({ runId, sourceId, externalIds: [releaseExternalId(repo.id, id)] });
        else await indexRelease(data as ReleaseLike);
      } catch (err) {
        if (!isGoneError(err)) throw err;
        await deleteDocuments({ runId, sourceId, externalIds: [releaseExternalId(repo.id, id)] });
      }
    }

    if (input.hooks && !input.hintOnly) await ensureRepoHook(octokit, repo, rc, input.hooks);

    // Incremental (or first backfill) pass over issues and PRs, oldest change first.
    await issuesPass();
    rc.backfilled = true;

    let discussionsOk = true;
    if (repo.has_discussions) {
      try {
        await discussionsPass();
      } catch (err) {
        if (err instanceof OutOfTime || errorStatus(err) === 429 || isAuthError(err)) throw err;
        discussionsOk = false; // e.g. GraphQL not allowed for this token; keep what we have
        console.warn(`[GitHub] Discussions skipped for a repository: ${truncateError(err instanceof Error ? err.message : String(err))}`);
      }
    }

    const reconcile = !input.hintOnly && (!rc.reconciledAt || Date.now() - Date.parse(rc.reconciledAt) > RECONCILE_EVERY_MS || input.trigger === "manual");
    const releaseIds = await releasesPass(reconcile);
    await filesPass(reconcile || Boolean(hint?.files));

    if (reconcile) {
      await reconcileRepo(discussionsOk, releaseIds);
      rc.reconciledAt = new Date().toISOString();
    }
    return true;
  } catch (err) {
    if (err instanceof OutOfTime) return false;
    throw err;
  }

  // ── Passes (hoisted helpers that close over this repository) ──

  async function issuesPass(): Promise<void> {
    const since = rc.issuesSince;
    const checkpoint = async (updatedAt: string) => {
      // `since` may be exclusive; step back a second so items sharing the timestamp are re-listed (and skipped).
      rc.issuesSince = new Date(Date.parse(updatedAt) - 1000).toISOString();
      await input.saveCursor();
    };
    if (repo.has_issues === false) {
      // Issues disabled: the issues endpoint 410s, list pull requests directly.
      const it = octokit.paginate.iterator(octokit.rest.pulls.list, {
        owner, repo: name, state: "all", sort: "updated", direction: "asc", per_page: 100,
      });
      for await (const page of it) {
        for (const pr of page.data) {
          if (since && pr.updated_at < since) continue;
          checkTime();
          if (!fresh(prExternalId(repo.id, pr.number), pr.updated_at)) await indexPull(pr.number);
          await checkpoint(pr.updated_at);
        }
      }
      return;
    }
    const it = octokit.paginate.iterator(octokit.rest.issues.listForRepo, {
      owner, repo: name, state: "all", sort: "updated", direction: "asc", per_page: 100,
      ...(since ? { since } : {}),
    });
    for await (const page of it) {
      for (const item of page.data) {
        checkTime();
        await handleItem(item as never, false);
        await checkpoint(item.updated_at);
      }
    }
  }

  async function indexDiscussion(d: DiscussionLike & { url?: string }) {
    await write({
      externalId: discussionExternalId(repo.id, d.number),
      title: `Discussion #${d.number}: ${d.title} (${repo.full_name})`,
      url: d.url ?? null,
      fileType: "github_discussion",
      content: discussionText(repo.full_name, d),
      sourceUpdatedAt: new Date(d.updatedAt),
      metadata: metadataFor({ kind: "discussion", number: d.number }),
    });
  }

  async function discussionsPass(): Promise<void> {
    const since = rc.discussionsSince;
    let after: string | null = null;
    let newest = since;
    for (;;) {
      checkTime();
      const res: DiscussionsPage = await githubGraphql<DiscussionsPage>(octokit, DISCUSSIONS_QUERY, { owner, name, after }, { sleep: input.sleep });
      const conn = res.repository?.discussions;
      if (!conn) break;
      let reachedKnown = false;
      for (const node of conn.nodes ?? []) {
        if (!node) continue;
        if (since && node.updatedAt <= since) {
          reachedKnown = true;
          break;
        }
        if (!newest || node.updatedAt > newest) newest = node.updatedAt;
        if (fresh(discussionExternalId(repo.id, node.number), node.updatedAt)) continue;
        checkTime();
        await indexDiscussion(await completeDiscussion(octokit, node, input.sleep));
      }
      if (reachedKnown || !conn.pageInfo.hasNextPage) break;
      after = conn.pageInfo.endCursor;
    }
    if (newest) rc.discussionsSince = newest;
  }

  async function indexRelease(r: ReleaseLike) {
    const title = releaseTitle(repo.full_name, r);
    const content = releaseText(repo.full_name, r);
    const externalId = releaseExternalId(repo.id, r.id);
    if (unchangedHash(externalId, title, content)) return;
    await write({
      externalId,
      title,
      url: r.html_url ?? null,
      fileType: "github_release",
      content,
      sourceUpdatedAt: new Date(r.published_at ?? r.created_at ?? Date.now()),
      metadata: metadataFor({ kind: "release", tag: r.tag_name }),
    });
  }

  /** Returns the ids of every published release when it listed all of them, else null. */
  async function releasesPass(all: boolean): Promise<Set<string> | null> {
    const releases: ReleaseLike[] = all
      ? ((await octokit.paginate(octokit.rest.repos.listReleases, { owner, repo: name, per_page: 100 })) as ReleaseLike[])
      : ((await octokit.rest.repos.listReleases({ owner, repo: name, per_page: 100 })).data as ReleaseLike[]);
    const ids = new Set<string>();
    for (const r of releases) {
      if (r.draft) continue;
      ids.add(releaseExternalId(repo.id, r.id));
      checkTime();
      await indexRelease(r);
    }
    return all ? ids : null;
  }

  async function filesPass(force: boolean): Promise<void> {
    if (!repo.default_branch) return;
    let tree: { sha: string; truncated: boolean; tree: Array<{ path?: string; type?: string; sha?: string; size?: number }> };
    try {
      tree = (await octokit.rest.git.getTree({ owner, repo: name, tree_sha: repo.default_branch, recursive: "1" })).data;
    } catch (err) {
      // 409: empty repository; 404: no default branch yet.
      if (errorStatus(err) === 409 || isGoneError(err)) tree = { sha: "empty", truncated: false, tree: [] };
      else throw err;
    }
    if (!force && rc.treeSha === tree.sha) return;

    const files = selectDocFiles(tree.tree);
    const wanted = new Set(files.map(f => fileExternalId(repo.id, f.path)));
    for (const f of files) {
      const externalId = fileExternalId(repo.id, f.path);
      const known = existing.get(externalId);
      if (known && known.indexStatus === "indexed" && (known.metadata as { sha?: string } | null)?.sha === f.sha) continue;
      checkTime();
      const { data: blob } = await octokit.rest.git.getBlob({ owner, repo: name, file_sha: f.sha });
      const content = Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8").toString("utf8");
      if (content.includes("\u0000")) continue; // binary despite the extension
      const { data: commits } = await octokit.rest.repos.listCommits({ owner, repo: name, path: f.path, sha: repo.default_branch, per_page: 1 });
      const changed = commits[0]?.commit?.committer?.date ?? commits[0]?.commit?.author?.date ?? null;
      const readme = isReadmePath(f.path);
      await write({
        externalId,
        title: readme ? `${repo.full_name} README` : `${f.path} (${repo.full_name})`,
        url: `${repo.html_url}/blob/${encodeURIComponent(repo.default_branch)}/${f.path.split("/").map(encodeURIComponent).join("/")}`,
        fileType: readme ? "github_readme" : "github_doc",
        content,
        sourceUpdatedAt: changed ? new Date(changed) : null,
        metadata: metadataFor({ kind: "file", path: f.path, sha: f.sha }),
      });
    }
    if (!tree.truncated) {
      const gone = [...existing.keys()].filter(id => id.startsWith(`${prefix}file:`) && !wanted.has(id));
      await deleteDocuments({ runId, sourceId, externalIds: gone });
    }
    rc.treeSha = tree.sha;
  }

  /** Full id listing: documents whose item no longer exists (deleted, transferred) are removed. */
  async function reconcileRepo(discussionsOk: boolean, releaseIds: Set<string> | null): Promise<void> {
    const live = new Set<string>();
    if (repo.has_issues === false) {
      for await (const page of octokit.paginate.iterator(octokit.rest.pulls.list, { owner, repo: name, state: "all", per_page: 100 })) {
        checkTime();
        for (const pr of page.data) live.add(prExternalId(repo.id, pr.number));
      }
    } else {
      for await (const page of octokit.paginate.iterator(octokit.rest.issues.listForRepo, { owner, repo: name, state: "all", per_page: 100 })) {
        checkTime();
        for (const item of page.data) live.add(item.pull_request ? prExternalId(repo.id, item.number) : issueExternalId(repo.id, item.number));
      }
    }
    const checkDiscussions = discussionsOk && repo.has_discussions;
    if (checkDiscussions) {
      let after: string | null = null;
      for (;;) {
        checkTime();
        const res: DiscussionIdsPage = await githubGraphql<DiscussionIdsPage>(octokit, DISCUSSION_IDS_QUERY, { owner, name, after }, { sleep: input.sleep });
        const conn = res.repository?.discussions;
        for (const n of conn?.nodes ?? []) if (n) live.add(discussionExternalId(repo.id, n.number));
        if (!conn?.pageInfo.hasNextPage) break;
        after = conn.pageInfo.endCursor;
      }
    }
    for (const id of releaseIds ?? []) live.add(id);

    const stale = [...existing.keys()].filter(id => {
      const kind = id.slice(prefix.length).split(":")[0];
      if (kind === "issue" || kind === "pr") return !live.has(id);
      if (kind === "discussion") return (checkDiscussions || !repo.has_discussions) && !live.has(id);
      if (kind === "release") return releaseIds !== null && !live.has(id);
      return false; // files are diffed against the tree in filesPass
    });
    await deleteDocuments({ runId, sourceId, externalIds: stale });
  }
}

// ── Discussions (GraphQL) ────────────────────────────────────────────────────

interface GqlComment {
  id: string;
  body: string;
  createdAt: string;
  author: { login: string } | null;
  replies?: { nodes: Array<{ body: string; createdAt: string; author: { login: string } | null } | null> } | null;
}

interface GqlDiscussion {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  category: { name: string } | null;
  answer: { id: string } | null;
  comments: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<GqlComment | null> };
}

interface DiscussionsPage {
  repository: {
    discussions: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<GqlDiscussion | null> };
  } | null;
}

interface DiscussionIdsPage {
  repository: {
    discussions: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ number: number } | null> };
  } | null;
}

const COMMENT_FIELDS = `id body createdAt author { login } replies(first: 30) { nodes { body createdAt author { login } } }`;
const DISCUSSION_FIELDS = `
  id number title body url createdAt updatedAt
  author { login } category { name } answer { id }
  comments(first: 50) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } }`;

const DISCUSSIONS_QUERY = `
  query($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      discussions(first: 25, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor }
        nodes { ${DISCUSSION_FIELDS} }
      }
    }
  }`;

const DISCUSSION_IDS_QUERY = `
  query($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      discussions(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { number } }
    }
  }`;

const DISCUSSION_QUERY = `
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { discussion(number: $number) { ${DISCUSSION_FIELDS} } }
  }`;

const MORE_COMMENTS_QUERY = `
  query($id: ID!, $after: String) {
    node(id: $id) { ... on Discussion { comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } } } }
  }`;

async function completeDiscussion(octokit: GitHubClient, d: GqlDiscussion, sleep?: (ms: number) => Promise<void>): Promise<DiscussionLike> {
  const comments = (d.comments.nodes ?? []).filter((c): c is GqlComment => Boolean(c));
  let page = d.comments.pageInfo;
  while (page.hasNextPage) {
    const res = await githubGraphql<{ node: { comments: GqlDiscussion["comments"] } | null }>(
      octokit, MORE_COMMENTS_QUERY, { id: d.id, after: page.endCursor }, { sleep }
    );
    if (!res.node) break;
    comments.push(...(res.node.comments.nodes ?? []).filter((c): c is GqlComment => Boolean(c)));
    page = res.node.comments.pageInfo;
  }
  return {
    number: d.number,
    title: d.title,
    body: d.body,
    url: d.url,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    author: d.author,
    category: d.category,
    answer: d.answer,
    comments: comments.map(c => ({
      id: c.id,
      body: c.body,
      createdAt: c.createdAt,
      author: c.author,
      replies: { nodes: (c.replies?.nodes ?? []).filter((r): r is NonNullable<typeof r> => Boolean(r)) },
    })),
  };
}

async function fetchDiscussion(
  octokit: GitHubClient,
  owner: string,
  name: string,
  number: number,
  sleep?: (ms: number) => Promise<void>
): Promise<DiscussionLike | null> {
  const res = await githubGraphql<{ repository: { discussion: GqlDiscussion | null } | null }>(
    octokit, DISCUSSION_QUERY, { owner, name, number }, { sleep }
  ).catch(err => {
    // GraphQL answers a missing discussion with a NOT_FOUND error.
    const errors = (err as { errors?: Array<{ type?: string }> }).errors;
    if (Array.isArray(errors) && errors.some(e => e?.type === "NOT_FOUND")) return { repository: { discussion: null } };
    throw err;
  });
  const d = res.repository?.discussion;
  return d ? completeDiscussion(octokit, d, sleep) : null;
}

// ── Repository webhooks (optional, when the token may manage them) ───────────

async function ensureRepoHook(
  octokit: GitHubClient,
  repo: RepoInfo,
  rc: RepoCursor,
  hooks: { secret: string; url: string }
): Promise<void> {
  if (rc.hookId) return;
  if (rc.hookCheckedAt && Date.now() - Date.parse(rc.hookCheckedAt) < HOOK_RETRY_MS) return;
  rc.hookCheckedAt = new Date().toISOString();
  try {
    const { data: existingHooks } = await octokit.rest.repos.listWebhooks({ owner: repo.owner.login, repo: repo.name, per_page: 100 });
    const mine = existingHooks.find(h => h.config?.url === hooks.url);
    if (mine) {
      // Ours from before (e.g. the secret was rotated since): make sure it signs with the current secret.
      await octokit.rest.repos.updateWebhookConfigForRepo({
        owner: repo.owner.login,
        repo: repo.name,
        hook_id: mine.id,
        url: hooks.url,
        content_type: "json",
        secret: hooks.secret,
        insecure_ssl: "0",
      });
      rc.hookId = mine.id;
      delete rc.hookError;
      return;
    }
    const { data } = await octokit.rest.repos.createWebhook({
      owner: repo.owner.login,
      repo: repo.name,
      active: true,
      events: [...GITHUB_WEBHOOK_EVENTS],
      config: { url: hooks.url, content_type: "json", secret: hooks.secret, insecure_ssl: "0" },
    });
    rc.hookId = data.id;
    delete rc.hookError;
  } catch (err) {
    const status = errorStatus(err);
    if (status === 429 || isAuthError(err)) throw err;
    // 403/404: not an admin of this repository; 422: hook limit reached. Polling still covers it.
    rc.hookError = status ? `HTTP ${status}` : "failed";
  }
}

export type { DocumentAccessInput };

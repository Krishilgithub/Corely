/**
 * GitHub webhooks: signature check, turning an event into deletions + a sync hint, and the
 * repository webhooks Noviant can create itself when the token may manage them.
 *
 * Signature: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(secret, raw body)>`
 * (https://docs.github.com/webhooks/using-webhooks/validating-webhook-deliveries).
 * Each GitHub source has its own secret (Source.config.webhookSecret, encrypted), generated on
 * connect; its webhook URL carries the source id: /api/webhooks/github?sid=<sourceId>.
 * A GitHub App or org-wide hook can instead use one shared GITHUB_WEBHOOK_SECRET and no `sid`.
 */
import { createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { appUrl } from "@/lib/app-url";
import { decrypt } from "@/lib/crypto";
import { errorStatus } from "@/lib/retry";
import { createGitHubClient, type GitHubClientOptions } from "./github-client";
import { unionList } from "./github-linear-sync-hints";
import {
  discussionExternalId,
  fileExternalId,
  isIndexableDocPath,
  issueExternalId,
  prExternalId,
  releaseExternalId,
} from "./github-content";

// ── Hints ────────────────────────────────────────────────────────────────────

export interface GitHubRepoHint {
  fullName?: string;
  /** Issue or PR numbers (an issue_comment can be on either; the connector checks). */
  issues?: number[];
  prs?: number[];
  discussions?: number[];
  releases?: number[];
  /** Docs files changed on the default branch. */
  files?: boolean;
  /** Visibility or collaborators changed. */
  acl?: boolean;
}

export interface GitHubSyncHint {
  provider: "github";
  /** Keyed by numeric repository id. */
  repos: Record<string, GitHubRepoHint>;
}

export function readGitHubHint(value: unknown): GitHubSyncHint | null {
  const v = value as Partial<GitHubSyncHint> | null | undefined;
  if (!v || v.provider !== "github" || !v.repos || typeof v.repos !== "object") return null;
  return v as GitHubSyncHint;
}

export function mergeGitHubHints(current: unknown, next: GitHubSyncHint): GitHubSyncHint {
  const base = readGitHubHint(current);
  if (!base) return next;
  const repos: Record<string, GitHubRepoHint> = { ...base.repos };
  for (const [id, h] of Object.entries(next.repos)) {
    const a = repos[id] ?? {};
    repos[id] = {
      fullName: h.fullName ?? a.fullName,
      issues: unionList(a.issues, h.issues),
      prs: unionList(a.prs, h.prs),
      discussions: unionList(a.discussions, h.discussions),
      releases: unionList(a.releases, h.releases),
      files: Boolean(a.files || h.files),
      acl: Boolean(a.acl || h.acl),
    };
  }
  return { provider: "github", repos };
}

// ── Signature ────────────────────────────────────────────────────────────────

export function signGitHubPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

export function verifyGitHubSignature(rawBody: string, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  return safeEqual(header.trim(), signGitHubPayload(rawBody, secret));
}

export function newWebhookSecret(): string {
  return randomBytes(32).toString("hex");
}

export function githubWebhookUrl(sourceId: string): string {
  return appUrl(`/api/webhooks/github?sid=${encodeURIComponent(sourceId)}`);
}

/** Events a repository webhook should send. */
export const GITHUB_WEBHOOK_EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "push",
  "release",
  "discussion",
  "discussion_comment",
  "repository",
  "member",
] as const;

// ── Event → plan ─────────────────────────────────────────────────────────────

export interface GitHubEventPlan {
  repoId: number;
  fullName: string;
  /** Delete these documents now. */
  deleteExternalIds: string[];
  /** Delete everything from the repository (it was deleted). */
  deleteRepo: boolean;
  /** Queue a sync with this hint (null = nothing to fetch). */
  hint: GitHubSyncHint | null;
}

interface Payload {
  action?: string;
  ref?: string;
  repository?: { id?: number; full_name?: string; default_branch?: string };
  issue?: { number?: number; pull_request?: unknown };
  pull_request?: { number?: number };
  discussion?: { number?: number };
  release?: { id?: number };
  commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
  head_commit?: { added?: string[]; modified?: string[]; removed?: string[] } | null;
  changes?: { repository?: unknown; owner?: unknown };
}

export function planGitHubEvent(event: string, payload: Payload): GitHubEventPlan | null {
  const repoId = payload.repository?.id;
  const fullName = payload.repository?.full_name;
  if (typeof repoId !== "number" || !fullName) return null;
  const plan: GitHubEventPlan = { repoId, fullName, deleteExternalIds: [], deleteRepo: false, hint: null };
  const hint = (h: GitHubRepoHint): GitHubSyncHint => ({ provider: "github", repos: { [String(repoId)]: { fullName, ...h } } });
  const action = payload.action ?? "";

  switch (event) {
    case "issues": {
      const n = payload.issue?.number;
      if (typeof n !== "number") return null;
      if (action === "deleted" || action === "transferred") plan.deleteExternalIds.push(issueExternalId(repoId, n));
      else plan.hint = hint({ issues: [n] });
      return plan;
    }
    case "issue_comment": {
      const n = payload.issue?.number;
      if (typeof n !== "number") return null;
      plan.hint = hint(payload.issue?.pull_request ? { prs: [n] } : { issues: [n] });
      return plan;
    }
    case "pull_request":
    case "pull_request_review":
    case "pull_request_review_comment":
    case "pull_request_review_thread": {
      const n = payload.pull_request?.number;
      if (typeof n !== "number") return null;
      plan.hint = hint({ prs: [n] });
      return plan;
    }
    case "discussion": {
      const n = payload.discussion?.number;
      if (typeof n !== "number") return null;
      if (action === "deleted" || action === "transferred") plan.deleteExternalIds.push(discussionExternalId(repoId, n));
      else plan.hint = hint({ discussions: [n] });
      return plan;
    }
    case "discussion_comment": {
      const n = payload.discussion?.number;
      if (typeof n !== "number") return null;
      plan.hint = hint({ discussions: [n] });
      return plan;
    }
    case "release": {
      const id = payload.release?.id;
      if (typeof id !== "number") return null;
      if (action === "deleted" || action === "unpublished") plan.deleteExternalIds.push(releaseExternalId(repoId, id));
      else plan.hint = hint({ releases: [id] });
      return plan;
    }
    case "push": {
      const branch = payload.repository?.default_branch;
      if (!branch || payload.ref !== `refs/heads/${branch}`) return null;
      const commits = payload.commits?.length ? payload.commits : payload.head_commit ? [payload.head_commit] : [];
      let touched = false;
      const removed = new Set<string>();
      for (const c of commits) {
        for (const p of [...(c.added ?? []), ...(c.modified ?? [])]) if (isIndexableDocPath(p)) touched = true;
        for (const p of c.removed ?? []) {
          if (isIndexableDocPath(p)) {
            touched = true;
            removed.add(p);
          }
        }
      }
      // GitHub lists at most 20 commits (and 3000 files) per push; a big push re-reads the tree anyway.
      if (!touched && (payload.commits?.length ?? 0) < 20) return null;
      plan.deleteExternalIds.push(...[...removed].map(p => fileExternalId(repoId, p)));
      plan.hint = hint({ files: true });
      return plan;
    }
    case "repository": {
      if (action === "deleted") {
        plan.deleteRepo = true;
        return plan;
      }
      if (["privatized", "publicized", "renamed", "transferred", "archived", "unarchived", "edited"].includes(action)) {
        plan.hint = hint({ acl: true });
        return plan;
      }
      return null;
    }
    case "member":
    case "team_add":
    case "membership": {
      plan.hint = hint({ acl: true });
      return plan;
    }
    default:
      return null;
  }
}

/** Whether a GitHub source covers this repository (selectedRepos empty = every repo it can see). */
export function sourceCoversRepo(config: unknown, fullName: string): boolean {
  const selected = (config as { selectedRepos?: unknown } | null)?.selectedRepos;
  if (!Array.isArray(selected) || selected.length === 0) return true;
  const want = fullName.toLowerCase();
  return selected.some(s => typeof s === "string" && s.toLowerCase() === want);
}

// ── Cleanup on disconnect ────────────────────────────────────────────────────

export interface RepoHookRef {
  fullName: string;
  hookId: number;
}

/** Webhooks Noviant created itself, from the connector's cursor (syncCursor.repos[id].hookId). */
export function createdRepoHooks(syncCursor: unknown): RepoHookRef[] {
  const repos = (syncCursor as { repos?: Record<string, { fullName?: unknown; hookId?: unknown }> } | null)?.repos;
  if (!repos || typeof repos !== "object") return [];
  const refs: RepoHookRef[] = [];
  for (const rc of Object.values(repos)) {
    if (typeof rc?.hookId === "number" && typeof rc.fullName === "string" && rc.fullName.includes("/")) {
      refs.push({ fullName: rc.fullName, hookId: rc.hookId });
    }
  }
  return refs;
}

/**
 * Delete the repository webhooks Noviant created for this source, for when it is disconnected.
 * Call it before the source row (and its token) is deleted. Best effort: never throws. Hooks added
 * by hand are left alone (they fail with 404 once the source is gone and can be removed in GitHub).
 */
export async function removeCreatedRepoHooks(
  source: { id: string; accessToken: string | null; syncCursor: unknown },
  options: GitHubClientOptions = {}
): Promise<{ removed: number; failed: number }> {
  const hooks = createdRepoHooks(source.syncCursor);
  if (hooks.length === 0 || !source.accessToken) return { removed: 0, failed: hooks.length };
  let token: string;
  try {
    token = decrypt(source.accessToken);
  } catch {
    return { removed: 0, failed: hooks.length };
  }
  const octokit = createGitHubClient(token, { retries: 1, ...options });
  let removed = 0;
  let failed = 0;
  for (const h of hooks) {
    const [owner, repo] = h.fullName.split("/");
    try {
      await octokit.rest.repos.deleteWebhook({ owner, repo, hook_id: h.hookId });
      removed++;
    } catch (err) {
      // 404: already deleted in GitHub (or the repository is gone).
      if (errorStatus(err) === 404) removed++;
      else failed++;
    }
  }
  if (failed > 0) console.warn(`[GitHub] Could not remove ${failed} of ${hooks.length} webhooks of source ${source.id}`);
  return { removed, failed };
}

export { issueExternalId, prExternalId };

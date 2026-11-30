/**
 * Pure helpers for the GitHub connector: external ids, which files count as docs, and the plain
 * text we index for issues, pull requests, discussions and releases.
 */

// ── External ids ─────────────────────────────────────────────────────────────
// Every document id starts with the repository's numeric id (stable across renames and transfers),
// so everything from one repository can be found and removed together.

export const repoPrefix = (repoId: number | string) => `gh:${repoId}:`;
export const issueExternalId = (repoId: number | string, n: number) => `gh:${repoId}:issue:${n}`;
export const prExternalId = (repoId: number | string, n: number) => `gh:${repoId}:pr:${n}`;
export const discussionExternalId = (repoId: number | string, n: number) => `gh:${repoId}:discussion:${n}`;
export const releaseExternalId = (repoId: number | string, id: number) => `gh:${repoId}:release:${id}`;
export const fileExternalId = (repoId: number | string, path: string) => `gh:${repoId}:file:${path}`;

/** Ids written before Wave 2 (readme_<repo>, issue_<id>, pr_<id>); removed once every repo is re-indexed. */
export function isLegacyExternalId(externalId: string): boolean {
  return !externalId.startsWith("gh:");
}

// ── Docs files ───────────────────────────────────────────────────────────────

/** Biggest markdown file we index (bytes). Bigger files are usually generated (changelogs, API dumps). */
export const MAX_DOC_FILE_BYTES = 256 * 1024;
/** Most markdown files indexed per repository. */
export const MAX_DOC_FILES_PER_REPO = 300;

const MARKDOWN_RE = /\.(md|mdx|markdown)$/i;
const SKIP_DIR_RE = /(^|\/)(node_modules|vendor|third_party|\.git|dist|build|out|\.next|coverage)\//i;

/**
 * Markdown on the default branch worth indexing: the README and other top-level markdown
 * (CONTRIBUTING, ARCHITECTURE…), anything under a docs/doc/documentation folder, and .github docs.
 */
export function isIndexableDocPath(path: string): boolean {
  if (!MARKDOWN_RE.test(path) || SKIP_DIR_RE.test(path)) return false;
  if (!path.includes("/")) return true;
  return /(^|\/)(docs?|documentation|wiki|adr|rfcs?)\//i.test(path) || path.startsWith(".github/");
}

export function isReadmePath(path: string): boolean {
  return /^readme(\.[a-z]+)?$/i.test(path.split("/").pop() ?? "") && !path.includes("/");
}

export interface TreeEntry {
  path?: string;
  type?: string;
  sha?: string;
  size?: number;
}

/** Docs files to index from a git tree: README first, then shortest paths, capped. */
export function selectDocFiles(tree: TreeEntry[], cap = MAX_DOC_FILES_PER_REPO): Array<{ path: string; sha: string; size: number }> {
  return tree
    .filter((e): e is { path: string; type: string; sha: string; size: number } =>
      e.type === "blob" && typeof e.path === "string" && typeof e.sha === "string" && isIndexableDocPath(e.path)
    )
    .filter(e => (e.size ?? 0) > 0 && (e.size ?? 0) <= MAX_DOC_FILE_BYTES)
    .sort((a, b) => {
      const ra = isReadmePath(a.path) ? 0 : 1;
      const rb = isReadmePath(b.path) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      const da = a.path.split("/").length;
      const db = b.path.split("/").length;
      return da !== db ? da - db : a.path.localeCompare(b.path);
    })
    .slice(0, cap)
    .map(e => ({ path: e.path, sha: e.sha, size: e.size ?? 0 }));
}

// ── Text ─────────────────────────────────────────────────────────────────────

interface UserRef {
  login?: string | null;
}

export interface CommentLike {
  user?: UserRef | null;
  author?: UserRef | null;
  body?: string | null;
  created_at?: string;
  createdAt?: string;
  path?: string | null;
}

function who(c: { user?: UserRef | null; author?: UserRef | null }): string {
  return c.user?.login || c.author?.login || "unknown";
}

function day(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : "";
}

function commentLines(comments: CommentLike[]): string[] {
  return [...comments]
    .filter(c => (c.body ?? "").trim())
    .sort((a, b) => (a.created_at ?? a.createdAt ?? "").localeCompare(b.created_at ?? b.createdAt ?? ""))
    .map(c => {
      const where = c.path ? ` on ${c.path}` : "";
      return `[${day(c.created_at ?? c.createdAt)}] ${who(c)}${where}: ${(c.body ?? "").trim()}`;
    });
}

function labelNames(labels: unknown): string {
  if (!Array.isArray(labels)) return "";
  return labels
    .map(l => (typeof l === "string" ? l : (l as { name?: string })?.name))
    .filter(Boolean)
    .join(", ");
}

export interface IssueLike {
  number: number;
  title: string;
  state?: string;
  state_reason?: string | null;
  body?: string | null;
  html_url?: string;
  user?: UserRef | null;
  assignees?: UserRef[] | null;
  labels?: unknown;
  milestone?: { title?: string } | null;
  created_at?: string;
  updated_at: string;
  closed_at?: string | null;
}

export function issueText(repoFullName: string, issue: IssueLike, comments: CommentLike[]): string {
  const assignees = (issue.assignees ?? []).map(a => a.login).filter(Boolean).join(", ");
  const labels = labelNames(issue.labels);
  const lines = [
    `Issue #${issue.number}: ${issue.title}`,
    `Repository: ${repoFullName}`,
    `State: ${issue.state ?? "open"}${issue.state_reason ? ` (${issue.state_reason})` : ""}`,
    `Author: ${issue.user?.login ?? "unknown"}`,
    assignees ? `Assignees: ${assignees}` : null,
    labels ? `Labels: ${labels}` : null,
    issue.milestone?.title ? `Milestone: ${issue.milestone.title}` : null,
    `Opened: ${day(issue.created_at)}${issue.closed_at ? ` · Closed: ${day(issue.closed_at)}` : ""}`,
    "",
    (issue.body ?? "").trim() || "No description provided.",
  ];
  const c = commentLines(comments);
  if (c.length) lines.push("", `Comments (${c.length}):`, ...c);
  return lines.filter(l => l !== null).join("\n");
}

export interface PullLike extends IssueLike {
  merged_at?: string | null;
  draft?: boolean;
  base?: { ref?: string };
  head?: { ref?: string };
}

export interface ReviewLike {
  user?: UserRef | null;
  body?: string | null;
  state?: string;
  submitted_at?: string;
}

export function pullText(
  repoFullName: string,
  pr: PullLike,
  comments: CommentLike[],
  reviewComments: CommentLike[],
  reviews: ReviewLike[]
): string {
  const state = pr.merged_at ? "merged" : pr.state ?? "open";
  const labels = labelNames(pr.labels);
  const lines = [
    `Pull request #${pr.number}: ${pr.title}`,
    `Repository: ${repoFullName}`,
    `State: ${state}${pr.draft ? " (draft)" : ""}`,
    `Author: ${pr.user?.login ?? "unknown"}`,
    pr.base?.ref || pr.head?.ref ? `Branches: ${pr.head?.ref ?? "?"} → ${pr.base?.ref ?? "?"}` : null,
    labels ? `Labels: ${labels}` : null,
    `Opened: ${day(pr.created_at)}${pr.merged_at ? ` · Merged: ${day(pr.merged_at)}` : pr.closed_at ? ` · Closed: ${day(pr.closed_at)}` : ""}`,
    "",
    (pr.body ?? "").trim() || "No description provided.",
  ];
  const reviewLines = reviews
    .filter(r => (r.body ?? "").trim() || r.state === "APPROVED" || r.state === "CHANGES_REQUESTED")
    .sort((a, b) => (a.submitted_at ?? "").localeCompare(b.submitted_at ?? ""))
    .map(r => `[${day(r.submitted_at)}] ${who(r)} ${String(r.state ?? "").toLowerCase().replace(/_/g, " ")}${(r.body ?? "").trim() ? `: ${(r.body ?? "").trim()}` : ""}`);
  if (reviewLines.length) lines.push("", `Reviews (${reviewLines.length}):`, ...reviewLines);
  const c = commentLines(comments);
  if (c.length) lines.push("", `Comments (${c.length}):`, ...c);
  const rc = commentLines(reviewComments);
  if (rc.length) lines.push("", `Review comments (${rc.length}):`, ...rc);
  return lines.filter(l => l !== null).join("\n");
}

export interface DiscussionLike {
  number: number;
  title: string;
  body?: string | null;
  url?: string;
  createdAt?: string;
  updatedAt: string;
  author?: UserRef | null;
  category?: { name?: string } | null;
  answer?: { id?: string } | null;
  comments: Array<CommentLike & { id?: string; replies?: { nodes?: CommentLike[] } | null }>;
}

export function discussionText(repoFullName: string, d: DiscussionLike): string {
  const lines = [
    `Discussion #${d.number}: ${d.title}`,
    `Repository: ${repoFullName}`,
    d.category?.name ? `Category: ${d.category.name}` : null,
    `Author: ${d.author?.login ?? "unknown"}`,
    `Started: ${day(d.createdAt)}${d.answer ? " · Answered" : ""}`,
    "",
    (d.body ?? "").trim() || "No description provided.",
  ];
  const thread: string[] = [];
  for (const c of [...d.comments].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))) {
    if ((c.body ?? "").trim()) {
      const answer = d.answer?.id && c.id === d.answer.id ? " (accepted answer)" : "";
      thread.push(`[${day(c.createdAt)}] ${who(c)}${answer}: ${(c.body ?? "").trim()}`);
    }
    for (const r of commentLines(c.replies?.nodes ?? [])) thread.push(`  ↳ ${r}`);
  }
  if (thread.length) lines.push("", "Comments:", ...thread);
  return lines.filter(l => l !== null).join("\n");
}

export interface ReleaseLike {
  id: number;
  name?: string | null;
  tag_name: string;
  body?: string | null;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  author?: UserRef | null;
  created_at?: string;
  published_at?: string | null;
}

export function releaseTitle(repoFullName: string, r: ReleaseLike): string {
  const name = (r.name ?? "").trim();
  return `Release ${name && name !== r.tag_name ? `${name} (${r.tag_name})` : r.tag_name} · ${repoFullName}`;
}

export function releaseText(repoFullName: string, r: ReleaseLike): string {
  return [
    `Release ${r.name?.trim() || r.tag_name}`,
    `Repository: ${repoFullName}`,
    `Tag: ${r.tag_name}${r.prerelease ? " (pre-release)" : ""}`,
    `Published: ${day(r.published_at ?? r.created_at)} by ${r.author?.login ?? "unknown"}`,
    "",
    (r.body ?? "").trim() || "No release notes.",
  ].join("\n");
}

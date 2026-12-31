/**
 * Who may see documents from a GitHub repository (CON-02).
 *
 * - Public repositories: `source` (anyone who can see the Noviant source; the repo is public anyway).
 * - Private and internal repositories: `restricted` to the repository's collaborators, as
 *   `external_user` principals with provider "github" and the lower-cased login, plus their public
 *   email when GitHub shows one. Collaborators come from `GET /repos/{owner}/{repo}/collaborators`
 *   (affiliation=all: direct, outside, via teams and via org base permission).
 * - If we may not list collaborators (needs push access), only the connecting user is listed. The
 *   source owner is always allowed by the pipeline, so this fails closed instead of widening access.
 *
 * Noviant users are matched to logins through ExternalIdentity(provider "github", externalId = lower-cased
 * login), written when someone connects GitHub.
 */
import { createHash } from "node:crypto";
import type { AccessPrincipal, DocumentAccessInput } from "@/modules/sources/pipeline";
import { isGoneError, type GitHubClient } from "./github-client";
import { errorStatus } from "@/lib/retry";

export const GITHUB_PROVIDER = "github";
/** Profile lookups (for public emails) per sync run; logins alone still work beyond this. */
export const MAX_PROFILE_LOOKUPS = 200;

export interface RepoVisibility {
  private: boolean;
  visibility?: string | null;
}

export function isPublicRepo(repo: RepoVisibility): boolean {
  if (repo.visibility) return repo.visibility === "public";
  return !repo.private;
}

export function githubLoginId(login: string): string {
  return login.trim().toLowerCase();
}

export interface Collaborator {
  login: string;
  email?: string | null;
}

export function repoAccess(
  repo: RepoVisibility,
  collaborators: Collaborator[] | null,
  connectingLogin: string | null
): DocumentAccessInput {
  if (isPublicRepo(repo)) return { mode: "source" };
  const principals: AccessPrincipal[] = [];
  const people = collaborators ?? [];
  for (const c of people) {
    if (!c.login) continue;
    principals.push({ type: "external_user", provider: GITHUB_PROVIDER, id: githubLoginId(c.login) });
    if (c.email) principals.push({ type: "email", id: c.email.toLowerCase() });
  }
  if (connectingLogin && !people.some(c => githubLoginId(c.login) === githubLoginId(connectingLogin))) {
    principals.push({ type: "external_user", provider: GITHUB_PROVIDER, id: githubLoginId(connectingLogin) });
  }
  return { mode: "restricted", principals };
}

/** Stable fingerprint of an access list, to notice when a repository's sharing changed. */
export function accessKey(access: DocumentAccessInput): string {
  const ids = (access.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id.toLowerCase()}`).sort();
  return createHash("sha256").update(`${access.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

/**
 * Per-run cache of collaborator lists and public emails, so a sync asks GitHub once per repository
 * and once per person no matter how many documents it writes.
 */
export class GitHubAccessResolver {
  private collaborators = new Map<number, Promise<Collaborator[] | null>>();
  private emails = new Map<string, Promise<string | null>>();
  private lookups = 0;

  constructor(
    private octokit: GitHubClient,
    private connectingLogin: string | null,
    private maxLookups = MAX_PROFILE_LOOKUPS
  ) {}

  async accessFor(repo: RepoVisibility & { id: number; name: string; owner: { login: string } }): Promise<DocumentAccessInput> {
    if (isPublicRepo(repo)) return { mode: "source" };
    let pending = this.collaborators.get(repo.id);
    if (!pending) {
      pending = this.loadCollaborators(repo.owner.login, repo.name);
      this.collaborators.set(repo.id, pending);
    }
    return repoAccess(repo, await pending, this.connectingLogin);
  }

  private async loadCollaborators(owner: string, repo: string): Promise<Collaborator[] | null> {
    let logins: string[];
    try {
      const rows = await this.octokit.paginate(this.octokit.rest.repos.listCollaborators, {
        owner,
        repo,
        affiliation: "all",
        per_page: 100,
      });
      logins = rows.map(r => r.login).filter(Boolean);
    } catch (err) {
      // 403: we may not list them (no push access). 404: gone. Fail closed either way.
      if (errorStatus(err) === 403 || isGoneError(err)) return null;
      throw err;
    }
    const out: Collaborator[] = [];
    for (const login of logins) out.push({ login, email: await this.publicEmail(login) });
    return out;
  }

  private publicEmail(login: string): Promise<string | null> {
    const key = githubLoginId(login);
    const cached = this.emails.get(key);
    if (cached) return cached;
    if (this.lookups >= this.maxLookups) return Promise.resolve(null);
    this.lookups++;
    const pending = this.octokit.rest.users
      .getByUsername({ username: login })
      .then(r => (r.data.email ? r.data.email.toLowerCase() : null))
      .catch(err => {
        if (isGoneError(err) || errorStatus(err) === 403) return null;
        throw err;
      });
    this.emails.set(key, pending);
    return pending;
  }
}

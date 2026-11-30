import { describe, expect, it } from "vitest";
import {
  verifyGitHubSignature,
  signGitHubPayload,
  planGitHubEvent,
  mergeGitHubHints,
  sourceCoversRepo,
  readGitHubHint,
} from "./github-webhooks";
import { selectDocFiles, isIndexableDocPath, issueText, pullText } from "./github-content";
import { repoAccess, accessKey, isPublicRepo } from "./github-acl";
import { normalizeGitHubError, parseOAuthScopes, canManageRepoHooks, githubScopes } from "./github-client";
import { HttpError } from "@/lib/retry";

const repository = { id: 42, full_name: "acme/core", default_branch: "main" };

describe("GitHub webhook signatures", () => {
  const body = JSON.stringify({ action: "opened", repository });
  it("accepts the right HMAC and rejects anything else", () => {
    const sig = signGitHubPayload(body, "s3cret");
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyGitHubSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyGitHubSignature(body, sig, "other")).toBe(false);
    expect(verifyGitHubSignature(`${body} `, sig, "s3cret")).toBe(false);
    expect(verifyGitHubSignature(body, sig.replace("sha256=", "sha1="), "s3cret")).toBe(false);
    expect(verifyGitHubSignature(body, null, "s3cret")).toBe(false);
    expect(verifyGitHubSignature(body, sig, "")).toBe(false);
  });
});

describe("planGitHubEvent", () => {
  it("deletes deleted/transferred issues and hints edited ones", () => {
    expect(planGitHubEvent("issues", { action: "deleted", repository, issue: { number: 7 } })).toMatchObject({
      deleteExternalIds: ["gh:42:issue:7"],
      hint: null,
    });
    expect(planGitHubEvent("issues", { action: "edited", repository, issue: { number: 7 } })?.hint).toEqual({
      provider: "github",
      repos: { "42": { fullName: "acme/core", issues: [7] } },
    });
  });

  it("routes comments on PRs to the PR", () => {
    const plan = planGitHubEvent("issue_comment", { action: "created", repository, issue: { number: 9, pull_request: {} } });
    expect(plan?.hint?.repos["42"].prs).toEqual([9]);
  });

  it("push: only default-branch docs changes, removed files deleted at once", () => {
    const push = (ref: string, removed: string[], modified: string[] = []) =>
      planGitHubEvent("push", { ref, repository, commits: [{ added: [], modified, removed }] });
    expect(push("refs/heads/feature", ["docs/a.md"])).toBeNull();
    expect(push("refs/heads/main", [], ["src/index.ts"])).toBeNull();
    const plan = push("refs/heads/main", ["docs/a.md", "src/x.ts"], ["README.md"]);
    expect(plan?.deleteExternalIds).toEqual(["gh:42:file:docs/a.md"]);
    expect(plan?.hint?.repos["42"].files).toBe(true);
  });

  it("repository deleted wipes the repo, visibility changes refresh access, releases are deleted", () => {
    expect(planGitHubEvent("repository", { action: "deleted", repository })?.deleteRepo).toBe(true);
    expect(planGitHubEvent("repository", { action: "privatized", repository })?.hint?.repos["42"].acl).toBe(true);
    expect(planGitHubEvent("release", { action: "deleted", repository, release: { id: 5 } })?.deleteExternalIds).toEqual(["gh:42:release:5"]);
    expect(planGitHubEvent("star", { action: "created", repository })).toBeNull();
    expect(planGitHubEvent("issues", { action: "opened", issue: { number: 1 } })).toBeNull();
  });

  it("merges hints from several events", () => {
    const a = planGitHubEvent("issues", { action: "edited", repository, issue: { number: 1 } })!.hint!;
    const b = planGitHubEvent("pull_request", { action: "edited", repository, pull_request: { number: 2 } })!.hint!;
    const merged = mergeGitHubHints(a, mergeGitHubHints(undefined, b));
    expect(merged.repos["42"]).toMatchObject({ issues: [1], prs: [2], files: false });
    expect(readGitHubHint({ provider: "linear" })).toBeNull();
  });

  it("honours the repository picker", () => {
    expect(sourceCoversRepo({ selectedRepos: [] }, "acme/core")).toBe(true);
    expect(sourceCoversRepo({ selectedRepos: ["Acme/Core"] }, "acme/core")).toBe(true);
    expect(sourceCoversRepo({ selectedRepos: ["acme/site"] }, "acme/core")).toBe(false);
  });
});

describe("GitHub content", () => {
  it("picks README and docs markdown, skips code, vendored and oversized files", () => {
    expect(isIndexableDocPath("README.md")).toBe(true);
    expect(isIndexableDocPath("docs/setup/install.mdx")).toBe(true);
    expect(isIndexableDocPath("src/readme.md")).toBe(false);
    expect(isIndexableDocPath("node_modules/x/docs/a.md")).toBe(false);
    const files = selectDocFiles([
      { path: "docs/z.md", type: "blob", sha: "1", size: 10 },
      { path: "README.md", type: "blob", sha: "2", size: 10 },
      { path: "docs/huge.md", type: "blob", sha: "3", size: 10_000_000 },
      { path: "docs", type: "tree", sha: "4" },
      { path: "index.ts", type: "blob", sha: "5", size: 10 },
    ]);
    expect(files.map(f => f.path)).toEqual(["README.md", "docs/z.md"]);
  });

  it("renders issues and PRs with comments in order", () => {
    const text = issueText(
      "acme/core",
      { number: 1, title: "Crash", body: "It crashes", updated_at: "2026-01-02T00:00:00Z", user: { login: "alice" }, labels: [{ name: "bug" }] },
      [
        { user: { login: "bob" }, body: "second", created_at: "2026-01-03T00:00:00Z" },
        { user: { login: "carol" }, body: "first", created_at: "2026-01-02T00:00:00Z" },
      ]
    );
    expect(text).toContain("Labels: bug");
    expect(text.indexOf("carol")).toBeLessThan(text.indexOf("bob"));
    const pr = pullText(
      "acme/core",
      { number: 2, title: "Fix", updated_at: "x", merged_at: "2026-01-05T00:00:00Z", base: { ref: "main" }, head: { ref: "fix" } },
      [],
      [{ user: { login: "dan" }, body: "nit", path: "a.ts", created_at: "2026-01-04T00:00:00Z" }],
      [{ user: { login: "erin" }, state: "APPROVED", body: "", submitted_at: "2026-01-04T00:00:00Z" }]
    );
    expect(pr).toContain("State: merged");
    expect(pr).toContain("erin approved");
    expect(pr).toContain("dan on a.ts: nit");
  });
});

describe("GitHub access mapping", () => {
  it("public repos follow the source, private/internal ones are restricted to collaborators", () => {
    expect(isPublicRepo({ private: false })).toBe(true);
    expect(isPublicRepo({ private: false, visibility: "internal" })).toBe(false);
    expect(repoAccess({ private: false }, null, "octo")).toEqual({ mode: "source" });
    const access = repoAccess({ private: true }, [{ login: "Alice", email: "Alice@Acme.test" }, { login: "bob" }], "octo");
    expect(access.mode).toBe("restricted");
    expect(access.principals).toEqual([
      { type: "external_user", provider: "github", id: "alice" },
      { type: "email", id: "alice@acme.test" },
      { type: "external_user", provider: "github", id: "bob" },
      { type: "external_user", provider: "github", id: "octo" },
    ]);
  });

  it("fails closed to the connecting user when collaborators cannot be listed", () => {
    expect(repoAccess({ private: true }, null, "Octo")).toEqual({
      mode: "restricted",
      principals: [{ type: "external_user", provider: "github", id: "octo" }],
    });
  });

  it("fingerprints access lists independent of order", () => {
    const a = repoAccess({ private: true }, [{ login: "a" }, { login: "b" }], null);
    const b = repoAccess({ private: true }, [{ login: "b" }, { login: "a" }], null);
    expect(accessKey(a)).toBe(accessKey(b));
    expect(accessKey(a)).not.toBe(accessKey({ mode: "source" }));
  });
});

describe("GitHub rate limits and scopes", () => {
  const err = (status: number, headers: Record<string, string>, message = "Forbidden") =>
    Object.assign(new Error(message), { status, response: { headers } });

  it("maps primary and secondary limits to HttpError(429) with the wait GitHub asked for", () => {
    const now = 1_700_000_000_000;
    const primary = normalizeGitHubError(err(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 30) }), now);
    expect(primary).toBeInstanceOf(HttpError);
    expect((primary as HttpError).status).toBe(429);
    expect((primary as HttpError).retryAfterMs).toBe(31_000);
    const secondary = normalizeGitHubError(err(403, { "retry-after": "12" }), now) as HttpError;
    expect(secondary.retryAfterMs).toBe(12_000);
    const abuse = normalizeGitHubError(err(403, {}, "You have exceeded a secondary rate limit"), now) as HttpError;
    expect(abuse.retryAfterMs).toBe(60_000);
    const plain = err(403, { "x-ratelimit-remaining": "4000" });
    expect(normalizeGitHubError(plain, now)).toBe(plain);
  });

  it("parses token scopes and only asks for hook admin when enabled", () => {
    expect(parseOAuthScopes("repo, read:org,admin:repo_hook")).toEqual(["repo", "read:org", "admin:repo_hook"]);
    expect(canManageRepoHooks(["repo"])).toBe(false);
    expect(canManageRepoHooks(["admin:repo_hook"])).toBe(true);
    expect(githubScopes({} as NodeJS.ProcessEnv)).not.toContain("admin:repo_hook");
    expect(githubScopes({ GITHUB_AUTO_WEBHOOKS: "true" } as unknown as NodeJS.ProcessEnv)).toContain("admin:repo_hook");
  });
});

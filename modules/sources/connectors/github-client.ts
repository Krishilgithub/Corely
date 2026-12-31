/**
 * Octokit client for the GitHub connector with one retry policy (lib/retry.ts) for every request:
 * REST, pagination and GraphQL all go through the `request` hook below.
 *
 * Rate limits (https://docs.github.com/rest/using-the-rest-api/rate-limits-for-the-rest-api):
 * - primary: 403/429 with `x-ratelimit-remaining: 0` → wait until `x-ratelimit-reset` (epoch seconds);
 * - secondary: 403/429 with `retry-after`, or a "secondary rate limit" message → wait retry-after
 *   (at least 60 s when GitHub gives no header, as its docs ask).
 * Both become HttpError(429, retryAfterMs). withRetry sleeps when the wait is ≤ 60 s; a longer wait
 * fails the run as transient and the job queue retries it later (cursors are saved as we go).
 * Octokit's own throttling/retry plugins are disabled so there is only one policy.
 */
import { Octokit } from "octokit";
import { HttpError, withRetry, errorStatus } from "@/lib/retry";

export interface GitHubClientOptions {
  /** Injected in tests (Octokit calls it for every request). */
  fetch?: typeof fetch;
  /** Injected in tests to skip real waits. */
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  now?: () => number;
}

export type GitHubClient = Octokit;

function header(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  const rec = headers as Record<string, unknown>;
  const key = Object.keys(rec).find(k => k.toLowerCase() === name);
  const v = key ? rec[key] : null;
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
}

/** Turns a GitHub rate-limit response into HttpError(429) with the wait GitHub asked for. Other errors pass through. */
export function normalizeGitHubError(err: unknown, now = Date.now()): unknown {
  const status = errorStatus(err);
  if (status !== 403 && status !== 429) return err;
  const e = err as { response?: { headers?: unknown; data?: unknown }; message?: string };
  const headers = e.response?.headers;
  const message = typeof e.message === "string" ? e.message : "";
  const remaining = header(headers, "x-ratelimit-remaining");
  const reset = header(headers, "x-ratelimit-reset");
  const retryAfter = header(headers, "retry-after");

  if (retryAfter && /^\d+$/.test(retryAfter)) {
    return new HttpError("GitHub secondary rate limit", 429, Number(retryAfter) * 1000);
  }
  if (remaining === "0" && reset && /^\d+$/.test(reset)) {
    const waitMs = Math.max(1000, Number(reset) * 1000 - now + 1000);
    return new HttpError(`GitHub API rate limit exhausted until ${new Date(Number(reset) * 1000).toISOString()}`, 429, waitMs);
  }
  if (/secondary rate limit|abuse detection/i.test(message)) {
    return new HttpError("GitHub secondary rate limit", 429, 60_000);
  }
  if (status === 429) return new HttpError("GitHub rate limit", 429, null);
  return err;
}

export function createGitHubClient(token: string, options: GitHubClientOptions = {}): GitHubClient {
  const octokit = new Octokit({
    auth: token,
    userAgent: "Noviant",
    throttle: { enabled: false },
    retry: { enabled: false },
    request: options.fetch ? { fetch: options.fetch } : undefined,
    // Octokit logs warnings (e.g. deprecations) with request details; keep the logs quiet.
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  const now = options.now ?? Date.now;
  octokit.hook.wrap("request", async (request, requestOptions) =>
    withRetry(
      async () => {
        try {
          return await request(requestOptions);
        } catch (err) {
          throw normalizeGitHubError(err, now());
        }
      },
      { retries: options.retries ?? 4, sleep: options.sleep }
    )
  );
  return octokit;
}

/** GraphQL with GitHub's GraphQL rate-limit error (HTTP 200 + errors[].type RATE_LIMITED) retried too. */
export async function githubGraphql<T>(
  octokit: GitHubClient,
  query: string,
  variables: Record<string, unknown>,
  options: Pick<GitHubClientOptions, "sleep"> = {}
): Promise<T> {
  return withRetry(
    async () => {
      try {
        return await octokit.graphql<T>(query, variables);
      } catch (err) {
        const errors = (err as { errors?: Array<{ type?: string }> }).errors;
        if (Array.isArray(errors) && errors.some(e => e?.type === "RATE_LIMITED")) {
          throw new HttpError("GitHub GraphQL rate limit", 429, 60_000);
        }
        throw err;
      }
    },
    { retries: 2, sleep: options.sleep }
  );
}

/** 404/410 (and 403 for repos we lost access to): the thing is gone for us. */
export function isGoneError(err: unknown): boolean {
  const status = errorStatus(err);
  return status === 404 || status === 410;
}

export function isAuthError(err: unknown): boolean {
  return errorStatus(err) === 401;
}

/** Scopes a classic OAuth token carries, from the `x-oauth-scopes` response header. */
export function parseOAuthScopes(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
}

export function canManageRepoHooks(scopes: string[]): boolean {
  return scopes.includes("admin:repo_hook") || scopes.includes("write:repo_hook");
}

/** OAuth scopes the connect route asks for. */
export function githubScopes(env: NodeJS.ProcessEnv = process.env): string[] {
  const scopes = ["repo", "read:org", "read:user", "user:email"];
  if (/^(1|true|yes)$/i.test(env.GITHUB_AUTO_WEBHOOKS ?? "")) scopes.push("admin:repo_hook");
  return scopes;
}

/**
 * GET /api/sources/:sourceId/github/repos?q=<search>
 * Repositories the GitHub account behind this source can see, for the sync-scope picker.
 * It calls GitHub with the owner's token, so only someone who may manage the source can use it.
 *
 * Every page of /user/repos is read (most recently updated first, up to MAX_REPOS), so accounts
 * with more than 100 repositories see all of them. `q` filters by owner/name on the server.
 * Response: an array of { id, name, fullName, private, updatedAt } (header X-Repos-Truncated: 1
 * when the account has more than MAX_REPOS).
 */

import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { decrypt } from "@/lib/crypto";
import { errorStatus } from "@/lib/retry";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { createGitHubClient, type GitHubClient } from "@/modules/sources/connectors/github-client";

export const dynamic = "force-dynamic";

/** Repositories listed at most (10 pages of 100). */
const MAX_REPOS = 1000;

interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  updated_at?: string | null;
}

/** Every repository the token can see, newest first, stopping at MAX_REPOS. */
async function listAllRepos(octokit: GitHubClient): Promise<{ repos: GitHubRepo[]; truncated: boolean }> {
  const repos: GitHubRepo[] = [];
  let truncated = false;
  await octokit.paginate("GET /user/repos", { per_page: 100, sort: "updated" }, (response, done) => {
    for (const r of response.data as GitHubRepo[]) {
      if (repos.length >= MAX_REPOS) {
        truncated = true;
        break;
      }
      repos.push(r);
    }
    if (repos.length >= MAX_REPOS) {
      truncated = truncated || Boolean(response.headers.link?.includes('rel="next"'));
      done();
    }
    return [];
  });
  return { repos, truncated };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const { sourceId } = await params;
    const user = await requirePermission(Permissions.SOURCES_WRITE);

    const access = await getSourceForUser(user, sourceId);
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change its repositories", 403);
    const { source } = access;

    if (source.type !== "github" || !source.accessToken) {
      return errorResponse("Invalid source type or no access token", 400);
    }

    const q = (request.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 200);
    let listed: Awaited<ReturnType<typeof listAllRepos>>;
    try {
      listed = await listAllRepos(createGitHubClient(decrypt(source.accessToken)));
    } catch (err) {
      // Log the status only: GitHub's error body can echo request details.
      const ghStatus = errorStatus(err);
      console.error(`[GitHub Repos API] GitHub answered ${ghStatus ?? "with an error"}`);
      const refused = ghStatus === 401 || ghStatus === 403;
      return errorResponse(
        refused ? "GitHub refused the stored token. Reconnect GitHub." : "Failed to fetch repositories from GitHub",
        refused ? 409 : 502,
      );
    }

    const repos = listed.repos
      .filter((repo) => !q || repo.full_name.toLowerCase().includes(q))
      .map((repo) => ({
        id: repo.id,
        name: repo.name,
        fullName: repo.full_name,
        private: repo.private,
        updatedAt: repo.updated_at ?? null,
      }));

    const response = successResponse(repos);
    if (listed.truncated) response.headers.set("X-Repos-Truncated", "1");
    return response;
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[GitHub Repos API] Error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

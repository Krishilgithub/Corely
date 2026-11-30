import { listWorkspaceMembers } from "@/lib/memberships";
import { listResponse, paging, parseFilter, requireScimToken, scimError, scimJson } from "@/lib/sso/scim";
import { externalIdsFor } from "@/lib/sso/scim";
import { createScimUser, memberResource, resourcesFor, scimFailure } from "../users";

export const dynamic = "force-dynamic";

/**
 * GET /api/scim/v2/Users[?filter=userName eq "…"][&startIndex=1&count=100]
 * The workspace's members as SCIM Users. Needs a SCIM token.
 */
export async function GET(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  try {
    const url = new URL(request.url);
    let filter;
    try {
      filter = parseFilter(url.searchParams.get("filter"));
    } catch (e) {
      return scimError(400, (e as Error).message, "invalidFilter");
    }
    let members = await listWorkspaceMembers(auth.workspaceId);
    if (filter) {
      const v = filter.value.toLowerCase();
      if (filter.attribute === "username" || filter.attribute === "emails.value" || filter.attribute === "emails") {
        members = members.filter((m) => m.email.toLowerCase() === v);
      } else if (filter.attribute === "externalid") {
        const ext = await externalIdsFor(auth.workspaceId, members.map((m) => m.userId));
        members = members.filter((m) => ext.get(m.userId) === filter.value);
      } else if (filter.attribute === "id") {
        members = members.filter((m) => m.userId === filter.value);
      } else if (filter.attribute === "displayname") {
        members = members.filter((m) => (m.name ?? "").toLowerCase() === v);
      } else {
        return scimError(400, `Filtering on ${filter.attribute} isn't supported`, "invalidFilter");
      }
    }
    const { startIndex, count } = paging(url);
    const page = members.slice(startIndex - 1, startIndex - 1 + count);
    return scimJson(listResponse(await resourcesFor(auth.workspaceId, page), members.length, startIndex));
  } catch (err) {
    return scimFailure(err, "GET /api/scim/v2/Users");
  }
}

/** POST /api/scim/v2/Users — provisions a user into the workspace. Needs a SCIM token. */
export async function POST(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return scimError(400, "Invalid JSON body", "invalidSyntax");
    const userId = await createScimUser(auth.workspaceId, body, request);
    return scimJson(await memberResource(auth.workspaceId, userId), 201);
  } catch (err) {
    return scimFailure(err, "POST /api/scim/v2/Users");
  }
}

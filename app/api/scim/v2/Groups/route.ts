import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { groupResource, listResponse, memberIdsFrom, newTeamData, paging, parseFilter, requireScimToken, scimError, scimJson } from "@/lib/sso/scim";
import { scimFailure } from "../users";
import { assertWorkspaceMembers, groupResourceFor } from "../groups";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/Groups[?filter=displayName eq "…"] — the workspace's teams. Needs a SCIM token. */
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
    const where: Record<string, unknown> = { workspaceId: auth.workspaceId };
    if (filter) {
      if (filter.attribute === "displayname") where.name = { equals: filter.value, mode: "insensitive" };
      else if (filter.attribute === "externalid") where.externalId = filter.value;
      else if (filter.attribute === "id") where.id = /^[0-9a-f-]{36}$/i.test(filter.value) ? filter.value : "00000000-0000-0000-0000-000000000000";
      else return scimError(400, `Filtering on ${filter.attribute} isn't supported`, "invalidFilter");
    }
    const { startIndex, count } = paging(url);
    const excludeMembers = (url.searchParams.get("excludedAttributes") ?? "").toLowerCase().includes("members");
    const [total, teams] = await Promise.all([
      prisma.team.count({ where }),
      prisma.team.findMany({
        where,
        orderBy: { createdAt: "asc" },
        skip: startIndex - 1,
        take: count,
        include: { users: { select: { id: true, email: true, name: true } } },
      }),
    ]);
    const resources = teams.map((t) => {
      const r = groupResource(t, excludeMembers ? [] : t.users);
      if (excludeMembers) delete (r as { members?: unknown }).members;
      return r;
    });
    return scimJson(listResponse(resources, total, startIndex));
  } catch (err) {
    return scimFailure(err, "GET /api/scim/v2/Groups");
  }
}

/** POST /api/scim/v2/Groups — creates a team from an IdP group. Needs a SCIM token. */
export async function POST(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const name = typeof body?.displayName === "string" ? body.displayName.trim() : "";
    if (!name) return scimError(400, "displayName is required", "invalidValue");
    const externalId = typeof body?.externalId === "string" ? body.externalId.slice(0, 256) : null;
    if (externalId && (await prisma.team.findFirst({ where: { workspaceId: auth.workspaceId, externalId } }))) {
      return scimError(409, "A group with this externalId already exists", "uniqueness");
    }
    const memberIds = Array.from(new Set(memberIdsFrom(body?.members)));
    await assertWorkspaceMembers(auth.workspaceId, memberIds);
    const team = await prisma.team.create({
      data: { ...newTeamData(auth.workspaceId, name, externalId), members: memberIds.length, users: { connect: memberIds.map((id) => ({ id })) } },
    });
    await logAudit({
      workspaceId: auth.workspaceId,
      userId: null,
      action: "scim.group_create",
      details: `SCIM created the team "${team.name}" with ${memberIds.length} member${memberIds.length === 1 ? "" : "s"}`,
      targetType: "team",
      targetId: team.id,
      metadata: { via: "scim" },
      request,
    });
    return scimJson(await groupResourceFor(auth.workspaceId, team.id), 201);
  } catch (err) {
    return scimFailure(err, "POST /api/scim/v2/Groups");
  }
}

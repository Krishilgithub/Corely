import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { memberIdsFrom, patchOps, requireScimToken, scimError, scimJson } from "@/lib/sso/scim";
import { ScimError, scimFailure } from "../../users";
import { changeTeamMembers, groupResourceFor } from "../../groups";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f-]{36}$/i;

async function team(workspaceId: string, id: string) {
  return UUID.test(id) ? prisma.team.findFirst({ where: { id, workspaceId } }) : null;
}

/** GET /api/scim/v2/Groups/:id. Needs a SCIM token. */
export async function GET(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    if (!(await team(auth.workspaceId, id))) return scimError(404, "Group not found");
    return scimJson(await groupResourceFor(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "GET /api/scim/v2/Groups/[id]");
  }
}

/** PUT /api/scim/v2/Groups/:id — replaces name, externalId and the member list. Needs a SCIM token. */
export async function PUT(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const t = await team(auth.workspaceId, id);
    if (!t) return scimError(404, "Group not found");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return scimError(400, "Invalid JSON body", "invalidSyntax");
    const name = typeof body.displayName === "string" && body.displayName.trim() ? body.displayName.trim().slice(0, 100) : t.name;
    const externalId = typeof body.externalId === "string" ? body.externalId.slice(0, 256) : null;
    await prisma.team.update({ where: { id }, data: { name, externalId } });
    await changeTeamMembers(auth.workspaceId, id, { replace: Array.from(new Set(memberIdsFrom(body.members))) }, request);
    return scimJson(await groupResourceFor(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "PUT /api/scim/v2/Groups/[id]");
  }
}

/**
 * PATCH /api/scim/v2/Groups/:id — add/remove/replace members, rename. Handles Okta
 * (`members` with [{value}]) and Entra ID (`members[value eq "…"]` paths). Needs a SCIM token.
 */
export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const t = await team(auth.workspaceId, id);
    if (!t) return scimError(404, "Group not found");
    const ops = patchOps(await request.json().catch(() => null));
    if (!ops) return scimError(400, "Expected a PatchOp with Operations", "invalidSyntax");

    const change: { add: string[]; remove: string[]; replace?: string[] } = { add: [], remove: [] };
    const data: { name?: string; externalId?: string | null } = {};
    for (const op of ops) {
      const path = (op.path ?? "").toLowerCase();
      if (!["add", "replace", "remove"].includes(op.op)) throw new ScimError(400, `Unsupported op "${op.op}"`, "invalidSyntax");
      if (path.startsWith("members")) {
        const ids = memberIdsFrom(op.value, op.path);
        if (op.op === "add") change.add.push(...ids);
        else if (op.op === "remove") {
          // `remove` with path "members" and no value/filter removes everyone (RFC 7644 §3.5.2.2).
          if (ids.length === 0 && path === "members") change.replace = [];
          else change.remove.push(...ids);
        } else change.replace = ids;
      } else if (path === "displayname") {
        if (typeof op.value === "string" && op.value.trim()) data.name = op.value.trim().slice(0, 100);
      } else if (path === "externalid") {
        data.externalId = op.op === "remove" ? null : typeof op.value === "string" ? op.value.slice(0, 256) : null;
      } else if (!op.path && op.value && typeof op.value === "object") {
        const v = op.value as Record<string, unknown>;
        if (typeof v.displayName === "string" && v.displayName.trim()) data.name = v.displayName.trim().slice(0, 100);
        if (typeof v.externalId === "string") data.externalId = v.externalId.slice(0, 256);
        if (Array.isArray(v.members)) {
          const ids = memberIdsFrom(v.members);
          if (op.op === "add") change.add.push(...ids);
          else change.replace = ids;
        }
      }
    }
    if (Object.keys(data).length) await prisma.team.update({ where: { id }, data });
    await changeTeamMembers(auth.workspaceId, id, change, request);
    if (data.name && data.name !== t.name) {
      await logAudit({ workspaceId: auth.workspaceId, userId: null, action: "scim.group_update", details: `SCIM renamed the team "${t.name}" to "${data.name}"`, targetType: "team", targetId: id, metadata: { via: "scim" }, request });
    }
    return scimJson(await groupResourceFor(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "PATCH /api/scim/v2/Groups/[id]");
  }
}

/** DELETE /api/scim/v2/Groups/:id — deletes the team (people stay in the workspace). Needs a SCIM token. */
export async function DELETE(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const t = await team(auth.workspaceId, id);
    if (!t) return scimError(404, "Group not found");
    await prisma.team.delete({ where: { id } });
    await logAudit({ workspaceId: auth.workspaceId, userId: null, action: "scim.group_delete", details: `SCIM deleted the team "${t.name}"`, targetType: "team", targetId: id, metadata: { via: "scim" }, request });
    return new Response(null, { status: 204 });
  } catch (err) {
    return scimFailure(err, "DELETE /api/scim/v2/Groups/[id]");
  }
}

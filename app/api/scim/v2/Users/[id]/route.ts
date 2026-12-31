import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { canManageMembers, countMemberManagers, findWorkspaceMember, removeMembership } from "@/lib/memberships";
import { patchOps, requireScimToken, scimError, scimJson } from "@/lib/sso/scim";
import { applyUserChanges, changesFromPatch, changesFromPut, memberResource, scimFailure } from "../../users";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f-]{36}$/i;

async function member(workspaceId: string, id: string) {
  return UUID.test(id) ? findWorkspaceMember(workspaceId, id) : null;
}

/** GET /api/scim/v2/Users/:id. Needs a SCIM token. */
export async function GET(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    if (!(await member(auth.workspaceId, id))) return scimError(404, "User not found");
    return scimJson(await memberResource(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "GET /api/scim/v2/Users/[id]");
  }
}

/** PUT /api/scim/v2/Users/:id — replaces name, email, externalId and active. Needs a SCIM token. */
export async function PUT(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const m = await member(auth.workspaceId, id);
    if (!m) return scimError(404, "User not found");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return scimError(400, "Invalid JSON body", "invalidSyntax");
    await applyUserChanges(auth.workspaceId, m, changesFromPut(body), request);
    return scimJson(await memberResource(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "PUT /api/scim/v2/Users/[id]");
  }
}

/** PATCH /api/scim/v2/Users/:id — PatchOp; `active: false` deactivates. Needs a SCIM token. */
export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const m = await member(auth.workspaceId, id);
    if (!m) return scimError(404, "User not found");
    const ops = patchOps(await request.json().catch(() => null));
    if (!ops) return scimError(400, "Expected a PatchOp with Operations", "invalidSyntax");
    await applyUserChanges(auth.workspaceId, m, changesFromPatch(ops), request);
    return scimJson(await memberResource(auth.workspaceId, id));
  } catch (err) {
    return scimFailure(err, "PATCH /api/scim/v2/Users/[id]");
  }
}

/**
 * DELETE /api/scim/v2/Users/:id — takes the person out of the workspace (sessions revoked; the
 * account is deactivated when it was their only workspace). Needs a SCIM token.
 */
export async function DELETE(request: Request, { params }: Ctx) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const { id } = await params;
  try {
    const m = await member(auth.workspaceId, id);
    if (!m) return scimError(404, "User not found");
    if (m.status === "active" && canManageMembers(m) && (await countMemberManagers(auth.workspaceId)) <= 1) {
      return scimError(409, "This is the workspace's last member manager; make someone else an admin in Noviant first", "mutability");
    }
    await removeMembership(auth.workspaceId, id);
    await prisma.externalIdentity.deleteMany({ where: { provider: `scim:${auth.workspaceId}`, userId: id } });
    await logAudit({
      workspaceId: auth.workspaceId,
      userId: null,
      action: "scim.user_delete",
      details: `SCIM removed ${m.email} from the workspace`,
      targetType: "user",
      targetId: id,
      metadata: { via: "scim" },
      request,
    });
    return new Response(null, { status: 204 });
  } catch (err) {
    return scimFailure(err, "DELETE /api/scim/v2/Users/[id]");
  }
}

/** SCIM Group (= Noviant Team) logic shared by /Groups and /Groups/:id. */
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { listWorkspaceMembers } from "@/lib/memberships";
import { groupResource } from "@/lib/sso/scim";
import { ScimError } from "./users";

export async function groupResourceFor(workspaceId: string, teamId: string) {
  const team = await prisma.team.findFirst({
    where: { id: teamId, workspaceId },
    include: { users: { select: { id: true, email: true, name: true } } },
  });
  return team ? groupResource(team, team.users) : null;
}

/** Only members of the workspace can be put in its teams. */
export async function assertWorkspaceMembers(workspaceId: string, ids: string[]) {
  if (ids.length === 0) return;
  const members = new Set((await listWorkspaceMembers(workspaceId)).map((m) => m.userId));
  const unknown = ids.filter((id) => !members.has(id));
  if (unknown.length) throw new ScimError(400, `Not members of this workspace: ${unknown.slice(0, 5).join(", ")}`, "invalidValue");
}

/** Sets a team's members (add / remove / replace) and keeps Team.members (the stored count) in step. */
export async function changeTeamMembers(
  workspaceId: string,
  teamId: string,
  change: { add?: string[]; remove?: string[]; replace?: string[] },
  request: Request
) {
  const team = await prisma.team.findFirst({ where: { id: teamId, workspaceId }, include: { users: { select: { id: true } } } });
  if (!team) throw new ScimError(404, "Group not found");
  const current = new Set(team.users.map((u) => u.id));
  let next = new Set(current);
  if (change.replace) next = new Set(change.replace);
  for (const id of change.add ?? []) next.add(id);
  for (const id of change.remove ?? []) next.delete(id);
  const toAdd = [...next].filter((id) => !current.has(id));
  const toRemove = [...current].filter((id) => !next.has(id));
  await assertWorkspaceMembers(workspaceId, toAdd);
  if (toAdd.length || toRemove.length) {
    await prisma.team.update({
      where: { id: teamId },
      data: {
        users: { connect: toAdd.map((id) => ({ id })), disconnect: toRemove.map((id) => ({ id })) },
        members: next.size,
      },
    });
    await logAudit({
      workspaceId,
      userId: null,
      action: "scim.group_members",
      details: `SCIM changed the members of team "${team.name}" (+${toAdd.length} / -${toRemove.length})`,
      targetType: "team",
      targetId: teamId,
      metadata: { via: "scim", added: toAdd.length, removed: toRemove.length },
      request,
    });
  }
}

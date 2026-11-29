import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { Permissions } from "@/lib/rbac";
import { z } from "zod";
import { writeAuditLog } from "@/app/api/workspace/members/helpers";

const updateSchema = z
  .object({
    name: z.string().trim().min(1, "Team name is required").max(100, "Keep the team name under 100 characters").optional(),
    focus: z.string().trim().max(100, "Keep the focus under 100 characters").optional(),
  })
  .refine((v) => v.name !== undefined || v.focus !== undefined, { message: "Nothing to update" });

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { workspaceId } = await requirePermission(Permissions.TEAMS_READ);

    const team = await prisma.team.findFirst({
      where: {
        id,
        workspaceId,
      },
      include: {
        users: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
            role: true,
            workspaceRole: {
              select: { name: true }
            }
          },
        },
      },
    });

    if (!team) {
      return errorResponse("Team not found", 404);
    }

    // Only real fields. Health, knowledge and actions are not measured, so they are left out.
    return successResponse({
      id: team.id,
      name: team.name,
      focus: team.focus,
      createdAt: team.createdAt,
      users: team.users,
      members: team.users.length, // The real number of people in the team
    });
  } catch (error) {
    console.error("GET /api/teams/[id] error:", error);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    return errorResponse("Internal server error", 500);
  }
}

/**
 * PATCH /api/teams/:id  { name?, focus? }
 * Renames a team or changes its focus. Needs teams:manage.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const user = await requirePermission(Permissions.TEAMS_MANAGE);

    const parsed = updateSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    }

    const team = await prisma.team.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!team) {
      return errorResponse("Team not found", 404);
    }

    const { name, focus } = parsed.data;
    const updated = await prisma.team.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(focus !== undefined ? { focus: focus || "General" } : {}),
      },
    });

    await writeAuditLog(user.workspaceId, user.id, "team_updated", {
      teamId: id,
      ...(name !== undefined && name !== team.name ? { fromName: team.name, toName: updated.name } : {}),
      ...(focus !== undefined && updated.focus !== team.focus ? { fromFocus: team.focus, toFocus: updated.focus } : {}),
    });

    return successResponse({ id: updated.id, name: updated.name, focus: updated.focus });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("PATCH /api/teams/[id] error:", error);
    return errorResponse("Internal server error", 500);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { workspaceId, id: userId } = await requirePermission(Permissions.TEAMS_MANAGE);

    const team = await prisma.team.findFirst({
      where: {
        id,
        workspaceId,
      },
    });

    if (!team) {
      return errorResponse("Team not found", 404);
    }

    await prisma.team.delete({
      where: { id },
    });

    await writeAuditLog(workspaceId, userId, "team_deleted", { teamId: id, teamName: team.name });

    return successResponse({ deleted: true });
  } catch (error) {
    console.error("DELETE /api/teams/[id] error:", error);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    return errorResponse("Internal server error", 500);
  }
}

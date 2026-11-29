import { auth, requirePermission } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { isKnownPermission, Permissions } from "@/lib/rbac";
import { writeAuditLog } from "@/app/api/workspace/members/helpers";

export async function GET() {
  try {
    const { workspace } = await auth();

    // Reading never writes: default roles are created with the workspace (register) and by
    // migrations, not by whoever happens to open this list first (ENT-27).
    const roles = await prisma.workspaceRole.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { createdAt: "asc" },
    });

    return successResponse(roles);
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/teams/roles error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

export async function POST(req: Request) {
  try {
    // Creating a role changes who can do what, so it needs the same right as managing members.
    const user = await requirePermission(Permissions.TEAMS_MANAGE);
    const data = await req.json();

    if (!data.name || typeof data.name !== "string" || !data.name.trim()) {
      return errorResponse("Role name is required", 400);
    }

    // Accept only permissions the app knows about (including opt-in ones such as
    // sources:read_all), and at least one, so the role is usable.
    const permissions: unknown[] = Array.isArray(data.permissions) ? data.permissions : [];
    if (permissions.length === 0) {
      return errorResponse("Pick at least one permission for the role", 400);
    }
    if (!permissions.every(isKnownPermission)) {
      return errorResponse("Unknown permission in the list", 400);
    }

    // Two roles with the same name would be impossible to tell apart in the member list.
    const duplicate = await prisma.workspaceRole.findFirst({
      where: { workspaceId: user.workspaceId, name: { equals: data.name.trim(), mode: "insensitive" } },
      select: { id: true },
    });
    if (duplicate) {
      return errorResponse("A role with this name already exists", 409);
    }

    const role = await prisma.workspaceRole.create({
      data: {
        workspaceId: user.workspaceId,
        name: data.name.trim(),
        permissions: Array.from(new Set(permissions)),
      },
    });

    await writeAuditLog(user.workspaceId, user.id, "role_created", {
      name: role.name,
      permissions: Array.from(new Set(permissions)),
    });

    return successResponse(role);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("POST /api/teams/roles error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

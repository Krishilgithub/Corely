import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { DefaultRoles } from "@/lib/rbac";
import { listUserWorkspaces, rememberLastWorkspace } from "@/lib/memberships";
import { reissueSessionFor, workspacesError } from "./shared";

export const dynamic = "force-dynamic";

/** GET /api/workspaces — every workspace the caller is an active member of, and which one is active. */
export async function GET() {
  try {
    const { user } = await auth();
    const workspaces = await listUserWorkspaces(user.id);
    return successResponse({
      activeWorkspaceId: user.workspaceId,
      workspaces: workspaces.map((w) => ({ ...w, active: w.id === user.workspaceId })),
    });
  } catch (error) {
    return workspacesError(error, "GET /api/workspaces");
  }
}

const createSchema = z.object({
  name: z.string().trim().min(1, "Enter a workspace name.").max(100, "Keep the workspace name under 100 characters."),
});

/**
 * POST /api/workspaces { name } — creates a new workspace with the default roles, makes the caller
 * its Admin, and switches this device into it.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);

    const limited = await rateLimit({ key: `workspace:create:${user.id}`, limit: 5, windowSec: 3600 });
    if (!limited.success) return errorResponse("You've created several workspaces in the last hour. Try again later.", 429);

    const name = parsed.data.name;
    const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "workspace";
    const slug = `${baseSlug}-${Date.now().toString(36).slice(-6)}`;

    const workspace = await prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({ data: { name, slug, plan: "trial" } });
      await tx.workspaceRole.createMany({
        data: Object.values(DefaultRoles).map((r) => ({ workspaceId: ws.id, name: r.name, description: r.description, permissions: r.permissions })),
      });
      const admin = await tx.workspaceRole.findFirstOrThrow({ where: { workspaceId: ws.id, name: DefaultRoles.ADMIN.name } });
      await tx.membership.create({ data: { userId: user.id, workspaceId: ws.id, roleId: admin.id, status: "active" } });
      return ws;
    });

    // Older accounts may have no membership row for their home workspace yet: keep it.
    await prisma.membership.upsert({
      where: { userId_workspaceId: { userId: user.id, workspaceId: user.workspaceId } },
      create: { userId: user.id, workspaceId: user.workspaceId, roleId: user.roleId, status: "active" },
      update: {},
    });

    await reissueSessionFor(session, user, workspace.id, request.headers);
    await rememberLastWorkspace(user.id, workspace.id, user.preferences);
    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "workspace.create",
      details: `Created the workspace "${name}"`,
      targetType: "workspace",
      targetId: workspace.id,
      request,
    });
    return successResponse({ workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, plan: workspace.plan } }, 201);
  } catch (error) {
    return workspacesError(error, "POST /api/workspaces");
  }
}

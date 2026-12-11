/**
 * POST /api/demo — open the caller's demo workspace ("Fieldwise (demo)"), creating it on first use.
 *
 * A demo workspace holds sample data for a fictional company: its sources sync without OAuth, and
 * outside actions (email, Slack, CRM updates) are simulated, never sent (lib/demo). On creation it is
 * seeded and its core sources start syncing right after the response, so the Pipeline page fills live.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { DefaultRoles } from "@/lib/rbac";
import { rememberLastWorkspace } from "@/lib/memberships";
import { DEMO_COMPANY, seedDemoWorkspace } from "@/lib/demo";
import { startDemoSyncs } from "@/lib/demo/start";
import { reissueSessionFor, workspacesError } from "../workspaces/shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The inline syncs keep the function alive after the response.
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();

    const existing = await prisma.membership.findFirst({
      where: { userId: user.id, status: "active", workspace: { settings: { path: ["demo"], equals: true } } },
      select: { workspaceId: true },
      orderBy: { createdAt: "desc" },
    });

    if (existing) {
      if (existing.workspaceId !== user.workspaceId) {
        await reissueSessionFor(session, user, existing.workspaceId, request.headers);
        await rememberLastWorkspace(user.id, existing.workspaceId, user.preferences);
      }
      return successResponse({ workspaceId: existing.workspaceId, created: false });
    }

    const limited = await rateLimit({ key: `workspace:create:${user.id}`, limit: 5, windowSec: 3600 });
    if (!limited.success) return errorResponse("You've created several workspaces in the last hour. Try again later.", 429);

    const name = DEMO_COMPANY.name;
    const slug = `fieldwise-demo-${Date.now().toString(36).slice(-6)}`;
    const workspace = await prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({ data: { name, slug, plan: "trial", settings: { demo: true } } });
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

    const { sources } = await seedDemoWorkspace(workspace.id, { id: user.id, name: user.name, email: user.email });
    await startDemoSyncs(sources);

    await reissueSessionFor(session, user, workspace.id, request.headers);
    await rememberLastWorkspace(user.id, workspace.id, user.preferences);
    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "workspace.create",
      details: `Created the demo workspace "${name}"`,
      targetType: "workspace",
      targetId: workspace.id,
      request,
    });
    return successResponse({ workspaceId: workspace.id, created: true }, 201);
  } catch (error) {
    return workspacesError(error, "POST /api/demo");
  }
}

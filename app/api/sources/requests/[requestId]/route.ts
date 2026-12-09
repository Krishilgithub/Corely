/**
 * POST   /api/sources/requests/:id  An admin approves a "connect" request: the connector is turned on
 *                                   for the requester (availability "on"; when the connector is kept
 *                                   to chosen roles, their role is added). The request closes and the
 *                                   requester is notified. Needs sources:manage. Audited.
 * DELETE /api/sources/requests/:id  Dismiss a request (sources:manage) or withdraw your own.
 */
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { Permissions, hasPermission } from "@/lib/rbac";
import { errorResponse, successResponse } from "@/lib/api-response";
import { createNotification } from "@/lib/notifications";
import { logAudit } from "@/lib/audit";
import {
  readConnectorPolicy,
  readConnectorRequests,
  withConnectorPolicy,
  withConnectorRequests,
  type ConnectorRule,
} from "@/lib/connector-policy";
import { providerDisplayName } from "@/app/dashboard/sources/components/catalog";

export const dynamic = "force-dynamic";

function routeError(err: unknown, where: string) {
  if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
  console.error(`${where} error:`, err instanceof Error ? err.message : "error");
  return errorResponse("Internal Server Error", 500);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const { user } = await auth();
    if (!hasPermission(user.workspaceRole?.permissions, Permissions.SOURCES_MANAGE)) {
      return errorResponse("Only people who manage sources can approve requests", 403);
    }
    const { requestId } = await params;
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    const requests = readConnectorRequests(workspace.settings);
    const req = requests.find((r) => r.id === requestId);
    if (!req) return errorResponse("That request was already handled", 404);
    if (req.kind !== "connect") return errorResponse("Only connect requests can be approved", 400);

    const policy = readConnectorPolicy(workspace.settings);
    const rule: ConnectorRule = { ...(policy.connectors[req.type] ?? {}) };
    const wasRestricted = (rule.connectRoleIds?.length ?? 0) > 0 || rule.availability === "admins" || rule.availability === "off";
    rule.availability = "on";
    if (wasRestricted && req.roleId) {
      rule.connectRoleIds = [...new Set([...(rule.connectRoleIds ?? []), req.roleId])];
    }
    const nextPolicy = { ...policy, connectors: { ...policy.connectors, [req.type]: rule } };
    const rest = requests.filter((r) => !(r.type === req.type && r.kind === "connect" && (r.id === req.id || r.roleId === req.roleId)));
    const settings = withConnectorRequests(withConnectorPolicy(workspace.settings, readConnectorPolicy(withConnectorPolicy({}, nextPolicy))), rest);
    await prisma.workspace.update({ where: { id: user.workspaceId }, data: { settings: settings as Prisma.InputJsonObject } });

    const name = providerDisplayName(req.type) ?? req.type;
    await createNotification({
      workspaceId: user.workspaceId,
      userId: req.userId,
      title: `You can connect ${name} now`,
      message: `${user.name || "An admin"} approved your request. Open Add a source to connect it.`,
      iconType: "CheckCircle2",
      link: "/dashboard/sources?add=1",
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "connector.request_approve",
      targetType: "connector",
      targetId: req.type,
      details: JSON.stringify({ requester: req.userId, roleAdded: wasRestricted && req.roleId ? req.roleId : null }),
      request,
    });
    return successResponse({ policy: readConnectorPolicy(settings), requests: rest });
  } catch (err) {
    return routeError(err, "POST /api/sources/requests/:id");
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const { user } = await auth();
    const { requestId } = await params;
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    const requests = readConnectorRequests(workspace.settings);
    const req = requests.find((r) => r.id === requestId);
    if (!req) return successResponse({ requests });
    const admin = hasPermission(user.workspaceRole?.permissions, Permissions.SOURCES_MANAGE);
    if (!admin && req.userId !== user.id) return errorResponse("You can only withdraw your own requests", 403);
    const rest = requests.filter((r) => r.id !== requestId);
    await prisma.workspace.update({
      where: { id: user.workspaceId },
      data: { settings: withConnectorRequests(workspace.settings, rest) as Prisma.InputJsonObject },
    });
    if (admin && req.userId !== user.id) {
      await logAudit({
        workspaceId: user.workspaceId,
        userId: user.id,
        action: "connector.request_dismiss",
        targetType: "connector",
        targetId: req.type,
        details: JSON.stringify({ requester: req.userId, kind: req.kind }),
        request,
      });
    }
    return successResponse({ requests: admin ? rest : rest.filter((r) => r.userId === user.id) });
  } catch (err) {
    return routeError(err, "DELETE /api/sources/requests/:id");
  }
}

/**
 * POST /api/sources/requests  A member asks an admin for a connector: { type, kind, note? }.
 *   kind "connect": they can't connect it (turned off, admins only, not their role, or no permission).
 *   kind "notify":  a tool Noviant can't connect yet: a planned one, or type "other" with the tool's
 *                   name as the note. Admins see the tally, a roadmap signal.
 * People who manage sources are notified. One open request per person, connector and kind.
 * Requests live in workspace.settings.connectorRequests (lib/connector-policy.ts).
 */
import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { Permissions, hasPermission } from "@/lib/rbac";
import { errorResponse, successResponse } from "@/lib/api-response";
import { createNotification } from "@/lib/notifications";
import { listWorkspaceMembers } from "@/lib/memberships";
import { logAudit } from "@/lib/audit";
import { readConnectorRequests, withConnectorRequests } from "@/lib/connector-policy";
import { CONNECTOR_TYPES, PLANNED, providerDisplayName } from "@/app/dashboard/sources/components/catalog";

export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    type: z.string().min(1).max(40),
    kind: z.enum(["connect", "notify"]),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid request", 400);
    const { type, kind, note } = parsed.data;
    const planned = PLANNED.find((p) => p.type === type);
    if (kind === "connect" && !CONNECTOR_TYPES.includes(type)) return errorResponse("Unknown connector", 400);
    if (kind === "notify" && !planned && !(type === "other" && note)) return errorResponse("Say which tool you need", 400);

    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    const requests = readConnectorRequests(workspace.settings);
    const existing = requests.find(
      (r) => r.userId === user.id && r.type === type && r.kind === kind && (type !== "other" || (r.note ?? "").toLowerCase() === (note ?? "").toLowerCase())
    );
    if (existing) return successResponse({ request: existing, duplicate: true });

    const created = {
      id: randomUUID(),
      type,
      kind,
      userId: user.id,
      userName: user.name || user.email,
      roleId: user.roleId ?? null,
      note: note || null,
      at: new Date().toISOString(),
    };
    await prisma.workspace.update({
      where: { id: user.workspaceId },
      data: { settings: withConnectorRequests(workspace.settings, [...requests, created]) as Prisma.InputJsonObject },
    });

    const name = type === "other" ? (note ?? "a tool") : (planned?.name ?? providerDisplayName(type) ?? type);
    const members = await listWorkspaceMembers(user.workspaceId).catch(() => []);
    const admins = [
      ...new Set(
        members
          .filter((m) => m.status === "active" && m.userId !== user.id && hasPermission(m.workspaceRole?.permissions, Permissions.SOURCES_MANAGE))
          .map((m) => m.userId)
      ),
    ].slice(0, 25);
    for (const adminId of admins) {
      await createNotification({
        workspaceId: user.workspaceId,
        userId: adminId,
        title: kind === "connect" ? `${created.userName} asked to connect ${name}` : `${created.userName} wants ${name}`,
        message:
          kind === "connect"
            ? `${note ? `“${note}” ` : ""}Review it under Add a source → Requests.`
            : `They asked for a connector Noviant doesn't have yet. See Add a source → Requests.`,
        iconType: "Database",
        link: "/dashboard/sources?add=1",
      });
    }

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "connector.request",
      targetType: "connector",
      targetId: type,
      details: JSON.stringify({ kind }),
      request,
    });
    return successResponse({ request: created, duplicate: false });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/sources/requests error:", err instanceof Error ? err.message : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

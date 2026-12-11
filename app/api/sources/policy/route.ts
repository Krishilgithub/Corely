/**
 * GET /api/sources/policy  Everything "Add a source" needs besides the catalog: the workspace
 *                          connector policy, which connectors this deployment has set up, what the
 *                          caller may connect (and why not), the plan's source meter, the actions
 *                          automations can take per tool, and the caller's open requests. People who
 *                          manage sources also get per-connector health and every open request.
 *                          Any signed-in member.
 * PUT /api/sources/policy  Change the policy: { defaultAvailability } and/or { type, rule } (rule null
 *                          resets the connector to the workspace default). Needs sources:manage.
 *                          Audited. Raising a connector's fastest interval slows existing sources
 *                          down to it; new exclusion rules remove matching documents at once.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions, hasPermission } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { errorResponse, successResponse } from "@/lib/api-response";
import { countSources } from "@/lib/billing/limits";
import { resolvePlan } from "@/lib/billing/plans";
import { listActions } from "@/lib/actions/registry";
import {
  ACTION_PROVIDER_SOURCE_TYPE,
  AVAILABILITIES,
  ACTION_MODES,
  connectBlock,
  effectiveRule,
  readConnectorPolicy,
  readConnectorRequests,
  readExclude,
  withConnectorPolicy,
  type ConnectorRule,
} from "@/lib/connector-policy";
import { clampSourceIntervals, purgeExcludedForType, teamIdsOf } from "@/lib/connector-policy-server";
import { connectorSetupMap } from "@/lib/connector-setup";
import { CONNECTOR_TYPES } from "@/app/dashboard/sources/components/catalog";
import { isDemoSettings } from "@/lib/demo/flags";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function routeError(err: unknown, where: string) {
  if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
  if (err instanceof Error && err.message.startsWith("Forbidden")) return errorResponse("Only people who manage sources can change connector settings", 403);
  console.error(`${where} error:`, err instanceof Error ? err.message : "error");
  return errorResponse("Internal Server Error", 500);
}

/** Labels of the actions automations can take in each connector. */
function actionsByType(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const a of listActions()) {
    const type = ACTION_PROVIDER_SOURCE_TYPE[a.provider];
    if (!type) continue;
    (out[type] ??= []).push(a.label);
  }
  return out;
}

export async function GET() {
  try {
    const { user } = await auth();
    const permissions = user.workspaceRole?.permissions;
    const canManage = hasPermission(permissions, Permissions.SOURCES_MANAGE);

    const [workspace, sourceCount, teamIds] = await Promise.all([
      prisma.workspace.findUniqueOrThrow({
        where: { id: user.workspaceId },
        select: { settings: true, plan: true, planStatus: true, seatLimit: true, createdAt: true, currentPeriodEnd: true },
      }),
      countSources(user.workspaceId),
      teamIdsOf(user.workspaceId, user.id),
    ]);
    const actor = { roleId: user.roleId ?? null, permissions, teamIds };
    const policy = readConnectorPolicy(workspace.settings);
    const requests = readConnectorRequests(workspace.settings);
    const resolved = resolvePlan(workspace);

    // A demo workspace connects sample data without OAuth: every connector is ready and open.
    const demo = isDemoSettings(workspace.settings);
    const blocks: Record<string, string | null> = {};
    for (const type of CONNECTOR_TYPES) blocks[type] = demo ? null : connectBlock(effectiveRule(policy, type), actor);

    let health: Record<string, { sources: number; errors: number; items: number; lastSyncedAt: string | null; owners: string[] }> | null = null;
    // Role names (any member can list roles) so "Who sees it" can name the admin's default roles.
    const roles = await prisma.workspaceRole.findMany({ where: { workspaceId: user.workspaceId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    // Team names, so admins can let chosen teams connect a tool.
    const teams = canManage
      ? await prisma.team.findMany({ where: { workspaceId: user.workspaceId }, orderBy: { name: "asc" }, select: { id: true, name: true } })
      : [];
    if (canManage) {
      const rows = await prisma.source.findMany({
        where: { workspaceId: user.workspaceId },
        select: { type: true, status: true, itemsIndexed: true, lastSyncedAt: true, user: { select: { name: true, email: true } } },
      });
      health = {};
      for (const r of rows) {
        const h = (health[r.type] ??= { sources: 0, errors: 0, items: 0, lastSyncedAt: null, owners: [] });
        h.sources += 1;
        if (r.status === "error") h.errors += 1;
        h.items += r.itemsIndexed;
        const at = r.lastSyncedAt?.toISOString() ?? null;
        if (at && (!h.lastSyncedAt || at > h.lastSyncedAt)) h.lastSyncedAt = at;
        const owner = r.user?.name || r.user?.email;
        if (owner && !h.owners.includes(owner)) h.owners.push(owner);
      }
    }

    return successResponse({
      userId: user.id,
      canManage,
      policy,
      demo,
      setUp: demo ? Object.fromEntries(CONNECTOR_TYPES.map((t) => [t, true])) : connectorSetupMap(CONNECTOR_TYPES),
      blocks,
      actions: actionsByType(),
      usage: { sources: sourceCount, limit: resolved.limits.sources, plan: resolved.plan.name },
      requests: canManage ? requests : requests.filter((r) => r.userId === user.id),
      health,
      roles,
      teams,
    });
  } catch (err) {
    return routeError(err, "GET /api/sources/policy");
  }
}

const excludeSchema = z.object({
  keywords: z.array(z.string().trim().min(1).max(120)).max(50),
  locations: z.array(z.string().trim().min(1).max(120)).max(50),
  olderThanMonths: z.number().int().min(1).max(240).nullable(),
  fileTypes: z.array(z.string().trim().min(1).max(12)).max(30),
});

const ruleSchema = z
  .object({
    availability: z.enum(AVAILABILITIES as [string, ...string[]]).optional(),
    connectRoleIds: z.array(z.guid()).max(50).optional(),
    connectTeamIds: z.array(z.guid()).max(50).optional(),
    defaultVisibility: z.enum(["everyone", "roles", "private"]).nullable().optional(),
    defaultRoleIds: z.array(z.guid()).max(50).optional(),
    lockVisibility: z.boolean().optional(),
    defaultIntervalMinutes: z.number().int().min(5).max(10080).nullable().optional(),
    minIntervalMinutes: z.number().int().min(5).max(10080).nullable().optional(),
    exclude: excludeSchema.optional(),
    actions: z.enum(ACTION_MODES as [string, ...string[]]).optional(),
  })
  .strict();

const putSchema = z
  .object({
    defaultAvailability: z.enum(AVAILABILITIES as [string, ...string[]]).optional(),
    type: z.string().optional(),
    rule: ruleSchema.nullable().optional(),
  })
  .strict()
  .refine((b) => b.defaultAvailability !== undefined || (b.type !== undefined && b.rule !== undefined), "Nothing to change");

export async function PUT(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SOURCES_MANAGE);
    const parsed = putSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid settings", 400);
    const body = parsed.data;
    if (body.type !== undefined && !CONNECTOR_TYPES.includes(body.type)) return errorResponse("Unknown connector", 400);

    // Roles named in the rule must belong to this workspace.
    const roleIds = [...(body.rule?.connectRoleIds ?? []), ...(body.rule?.defaultRoleIds ?? [])];
    if (roleIds.length) {
      const found = await prisma.workspaceRole.count({ where: { workspaceId: user.workspaceId, id: { in: [...new Set(roleIds)] } } });
      if (found !== new Set(roleIds).size) return errorResponse("Some of those roles are not in this workspace", 400);
    }
    const teamIds = [...new Set(body.rule?.connectTeamIds ?? [])];
    if (teamIds.length) {
      const found = await prisma.team.count({ where: { workspaceId: user.workspaceId, id: { in: teamIds } } });
      if (found !== teamIds.length) return errorResponse("Some of those teams are not in this workspace", 400);
    }
    if (body.rule?.defaultVisibility === "roles" && !(body.rule.defaultRoleIds ?? []).length) {
      return errorResponse("Pick at least one role for the default visibility", 400);
    }
    const min = body.rule?.minIntervalMinutes ?? null;
    const def = body.rule?.defaultIntervalMinutes ?? null;
    if (min !== null && def !== null && def < min) {
      return errorResponse("The default schedule can't be faster than the fastest one allowed", 400);
    }

    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    const current = readConnectorPolicy(workspace.settings);
    const next = { defaultAvailability: current.defaultAvailability, connectors: { ...current.connectors } };
    if (body.defaultAvailability) next.defaultAvailability = body.defaultAvailability as typeof next.defaultAvailability;

    const before = body.type ? effectiveRule(current, body.type) : null;
    if (body.type && body.rule !== undefined) {
      if (body.rule === null) {
        delete next.connectors[body.type];
      } else {
        const r = body.rule;
        const rule: ConnectorRule = {};
        if (r.availability) rule.availability = r.availability as ConnectorRule["availability"];
        if (r.connectRoleIds?.length) rule.connectRoleIds = [...new Set(r.connectRoleIds)];
        if (r.connectTeamIds?.length) rule.connectTeamIds = [...new Set(r.connectTeamIds)];
        if (r.defaultVisibility) rule.defaultVisibility = r.defaultVisibility;
        if (r.defaultVisibility === "roles" && r.defaultRoleIds?.length) rule.defaultRoleIds = [...new Set(r.defaultRoleIds)];
        if (r.lockVisibility && r.defaultVisibility) rule.lockVisibility = true;
        if (def) rule.defaultIntervalMinutes = def;
        if (min) rule.minIntervalMinutes = min;
        if (r.exclude) {
          const ex = readExclude(r.exclude);
          if (ex.keywords.length || ex.locations.length || ex.olderThanMonths !== null || ex.fileTypes.length) rule.exclude = ex;
        }
        if (r.actions && r.actions !== "allowed") rule.actions = r.actions as ConnectorRule["actions"];
        if (Object.keys(rule).length) next.connectors[body.type] = rule;
        else delete next.connectors[body.type];
      }
    }

    // Re-read through the parser so what's stored is exactly what readers will see.
    const saved = readConnectorPolicy(withConnectorPolicy({}, next));
    await prisma.workspace.update({
      where: { id: user.workspaceId },
      data: { settings: withConnectorPolicy(workspace.settings, saved) as Prisma.InputJsonObject },
    });

    let slowed = 0;
    let removed = 0;
    if (body.type) {
      const after = effectiveRule(saved, body.type);
      if (after.minIntervalMinutes) slowed = await clampSourceIntervals(user.workspaceId, body.type, after.minIntervalMinutes);
      if (JSON.stringify(after.exclude) !== JSON.stringify(before?.exclude)) removed = await purgeExcludedForType(user.workspaceId, body.type);
    }

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "connector.policy",
      targetType: "connector",
      targetId: body.type ?? "default",
      details: JSON.stringify({
        ...(body.defaultAvailability ? { defaultAvailability: body.defaultAvailability } : {}),
        ...(body.type ? { type: body.type, rule: body.type in saved.connectors ? saved.connectors[body.type] : "reset" } : {}),
        ...(slowed ? { sourcesSlowed: slowed } : {}),
        ...(removed ? { documentsRemoved: removed } : {}),
      }),
      request,
    });

    return successResponse({ policy: saved, slowed, removed });
  } catch (err) {
    return routeError(err, "PUT /api/sources/policy");
  }
}

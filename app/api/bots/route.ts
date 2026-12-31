/**
 * GET   /api/bots  Noviant in Slack and Teams for this workspace: is each bot configured on this
 *                  deployment, is it on here, the URLs/command to register, and whether the caller's
 *                  own Slack/Teams account is linked. Any member (they need it to know how to link).
 * PATCH /api/bots  Turn each bot on/off, choose how Slack channel answers are delivered, connect a
 *                  Microsoft Entra tenant. Needs settings:manage. Audited.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions, hasPermission } from "@/lib/rbac";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { errorResponse, successResponse } from "@/lib/api-response";
import {
  missingSlackScopes,
  readBotSettings,
  slackSigningSecret,
  SLACK_SLASH_COMMAND,
  TENANT_ID_RE,
  teamsBotEnv,
  withBotSettings,
} from "@/lib/bots/settings";

export const dynamic = "force-dynamic";

function routeError(err: unknown, where: string) {
  if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
  if (err instanceof Error && err.message.startsWith("Forbidden")) return errorResponse("Only people who manage workspace settings can change this", 403);
  console.error(`${where} error:`, err instanceof Error ? err.name : "error");
  return errorResponse("Internal Server Error", 500);
}

async function statusFor(user: { id: string; workspaceId: string; workspaceRole?: { permissions: unknown } | null }) {
  const [workspace, slackSources, identities] = await Promise.all([
    prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } }),
    prisma.source.findMany({ where: { workspaceId: user.workspaceId, type: "slack" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, config: true } }),
    prisma.externalIdentity.findMany({ where: { userId: user.id, provider: { in: ["slack", "microsoft"] } }, select: { provider: true } }),
  ]);
  const settings = readBotSettings(workspace.settings);
  const teamsEnv = teamsBotEnv();
  return {
    canManage: hasPermission(user.workspaceRole?.permissions, Permissions.SETTINGS_MANAGE),
    slack: {
      configured: Boolean(slackSigningSecret()),
      enabled: settings.slack.enabled,
      channelReplies: settings.slack.channelReplies,
      slashCommand: SLACK_SLASH_COMMAND,
      urls: {
        commands: appUrl("/api/bots/slack/commands"),
        interactivity: appUrl("/api/bots/slack/interactivity"),
        events: appUrl("/api/webhooks/slack"),
      },
      workspaces: slackSources.map((s) => {
        const config = (s.config ?? {}) as { teamName?: unknown; scope?: unknown };
        return {
          sourceId: s.id,
          teamName: typeof config.teamName === "string" ? config.teamName : s.name,
          missingScopes: missingSlackScopes(config.scope),
        };
      }),
      linked: identities.some((i) => i.provider === "slack"),
    },
    teams: {
      configured: Boolean(teamsEnv),
      enabled: settings.teams.enabled,
      tenantId: settings.teams.tenantId,
      messagingEndpoint: appUrl("/api/bots/teams/messages"),
      linked: identities.some((i) => i.provider === "microsoft"),
    },
  };
}

export async function GET() {
  try {
    const { user } = await auth();
    return successResponse(await statusFor(user));
  } catch (err) {
    return routeError(err, "GET /api/bots");
  }
}

const patchSchema = z
  .object({
    slack: z
      .object({
        enabled: z.boolean().optional(),
        channelReplies: z.enum(["auto", "private"]).optional(),
      })
      .strict()
      .optional(),
    teams: z
      .object({
        enabled: z.boolean().optional(),
        tenantId: z
          .string()
          .trim()
          .refine((v) => v === "" || TENANT_ID_RE.test(v), "Enter the tenant ID as a GUID, e.g. 72f988bf-86f1-41af-91ab-2d7cd011db47.")
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export async function PATCH(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    const body = parsed.data;

    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    const current = readBotSettings(workspace.settings);
    const tenantInput = body.teams?.tenantId;
    const next = {
      slack: { ...current.slack, ...(body.slack ?? {}) },
      teams: {
        enabled: body.teams?.enabled ?? current.teams.enabled,
        tenantId: tenantInput === undefined ? current.teams.tenantId : tenantInput ? tenantInput.toLowerCase() : null,
      },
    };
    await prisma.workspace.update({
      where: { id: user.workspaceId },
      data: { settings: withBotSettings(workspace.settings, next) as object },
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "bots.settings_update",
      details: "Changed Noviant in Slack and Teams settings",
      targetType: "workspace",
      targetId: user.workspaceId,
      metadata: {
        slackEnabled: next.slack.enabled,
        slackChannelReplies: next.slack.channelReplies,
        teamsEnabled: next.teams.enabled,
        teamsTenantId: next.teams.tenantId,
      },
      request,
    });
    return successResponse(await statusFor(user));
  } catch (err) {
    return routeError(err, "PATCH /api/bots");
  }
}

/**
 * POST /api/bots/test  { platform: "slack" | "teams" }
 *
 * The Settings "Test" button. Checks the real setup without posting anything:
 *  Slack: signing secret set; for each Slack workspace connected here, the stored bot token works
 *         (auth.test) and holds the scopes the bot needs.
 *  Teams: app id/password set; Microsoft Entra issues a Bot Connector token for them; a tenant is
 *         connected to this workspace.
 * Needs settings:manage. Never returns tokens or provider error bodies.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { decrypt } from "@/lib/crypto";
import { errorResponse, successResponse } from "@/lib/api-response";
import { SlackClient, SlackApiError } from "@/modules/sources/connectors/slack-api";
import { missingSlackScopes, readBotSettings, slackSigningSecret, teamsBotEnv } from "@/lib/bots/settings";
import { getBotConnectorToken } from "@/lib/bots/teams/api";

export const dynamic = "force-dynamic";

interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

const bodySchema = z.object({ platform: z.enum(["slack", "teams"]) });

async function slackChecks(workspaceId: string): Promise<Check[]> {
  const checks: Check[] = [];
  const secret = Boolean(slackSigningSecret());
  checks.push({
    label: "Signing secret",
    ok: secret,
    detail: secret ? "SLACK_SIGNING_SECRET is set." : "SLACK_SIGNING_SECRET is not set on this deployment.",
  });
  const sources = await prisma.source.findMany({
    where: { workspaceId, type: "slack" },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, accessToken: true, config: true },
  });
  if (sources.length === 0) {
    checks.push({ label: "Slack workspace", ok: false, detail: "No Slack workspace is connected. Connect Slack on the Sources page first." });
    return checks;
  }
  for (const s of sources) {
    const config = (s.config ?? {}) as { teamName?: unknown; scope?: unknown };
    const name = typeof config.teamName === "string" ? config.teamName : s.name;
    if (!s.accessToken) {
      checks.push({ label: name, ok: false, detail: "No bot token stored. Reconnect Slack." });
      continue;
    }
    try {
      const res = await new SlackClient({ token: decrypt(s.accessToken), retry: { retries: 1 } }).call<{ team?: string; user?: string }>("auth.test");
      const missing = missingSlackScopes(config.scope);
      checks.push({
        label: name,
        ok: missing.length === 0,
        detail: missing.length
          ? `The bot token works, but it is missing ${missing.join(", ")}. Add them to the Slack app and reconnect Slack.`
          : `Bot token works (${res.user ?? "bot"} in ${res.team ?? name}).`,
      });
    } catch (err) {
      const code = err instanceof SlackApiError ? err.code : "unreachable";
      checks.push({ label: name, ok: false, detail: `Slack refused the bot token (${code}). Reconnect Slack.` });
    }
  }
  return checks;
}

async function teamsChecks(workspaceId: string): Promise<Check[]> {
  const checks: Check[] = [];
  const env = teamsBotEnv();
  checks.push({
    label: "Azure Bot credentials",
    ok: Boolean(env),
    detail: env ? "MICROSOFT_APP_ID and MICROSOFT_APP_PASSWORD are set." : "MICROSOFT_APP_ID and MICROSOFT_APP_PASSWORD are not set on this deployment.",
  });
  if (env) {
    try {
      await getBotConnectorToken(env);
      checks.push({ label: "Microsoft Entra sign-in", ok: true, detail: "Entra issued a Bot Connector token for the app." });
    } catch (err) {
      checks.push({ label: "Microsoft Entra sign-in", ok: false, detail: err instanceof Error ? err.message : "Entra refused the credentials." });
    }
  }
  const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { settings: true } });
  const tenantId = readBotSettings(ws.settings).teams.tenantId;
  checks.push({
    label: "Teams organization",
    ok: Boolean(tenantId),
    detail: tenantId ? `Tenant ${tenantId} is connected to this workspace.` : "No Microsoft Entra tenant is connected to this workspace yet.",
  });
  return checks;
}

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Choose slack or teams", 400);
    const checks = parsed.data.platform === "slack" ? await slackChecks(user.workspaceId) : await teamsChecks(user.workspaceId);
    return successResponse({ platform: parsed.data.platform, ok: checks.every((c) => c.ok), checks });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
    if (err instanceof Error && err.message.startsWith("Forbidden")) return errorResponse("Only people who manage workspace settings can run this test", 403);
    console.error("POST /api/bots/test error:", err instanceof Error ? err.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * GET /api/sources/github/callback — end of the GitHub OAuth flow.
 *
 * Exchanges the code, records who connected (ExternalIdentity: GitHub login + primary email, used to
 * match restricted documents to Noviant users), creates the source (or refreshes the token of this
 * user's existing source for the same GitHub account) with a per-source webhook secret, and queues
 * the first sync a few minutes out so the repository picker can be saved first.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { fetchWithRetry } from "@/lib/retry";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { recordGitHubIdentity } from "@/modules/sources/connectors/github";
import { newWebhookSecret } from "@/modules/sources/connectors/github-webhooks";
import { parseOAuthScopes } from "@/modules/sources/connectors/github-client";

export const dynamic = "force-dynamic";

const PROVIDER = "github";
/** Time to pick repositories before the first sync starts (it reads the selection when it runs). */
const FIRST_SYNC_DELAY_MS = 3 * 60_000;
const GITHUB_HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "Noviant", "X-GitHub-Api-Version": "2022-11-28" };

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret) return sourcesRedirect({ error: "not_configured", provider: PROVIDER });

  // ── Code → token ──
  let accessToken: string;
  try {
    const res = await fetchWithRetry("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: appUrl("/api/sources/github/callback") }),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !data.access_token) throw new Error(`token exchange failed (${res.status}${data.error ? `, ${data.error}` : ""})`);
    accessToken = data.access_token;
  } catch (err) {
    console.error("[GitHub Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  // ── Who connected ──
  let login: string;
  let githubUserId: number;
  let email: string | null = null;
  let scopes: string[] = [];
  try {
    const auth = { ...GITHUB_HEADERS, Authorization: `Bearer ${accessToken}` };
    const userRes = await fetchWithRetry("https://api.github.com/user", { headers: auth });
    if (!userRes.ok) throw new Error(`GET /user ${userRes.status}`);
    const user = (await userRes.json()) as { login: string; id: number; email?: string | null };
    login = user.login;
    githubUserId = user.id;
    email = user.email ?? null;
    scopes = parseOAuthScopes(userRes.headers.get("x-oauth-scopes"));
    if (scopes.includes("user:email") || scopes.includes("user")) {
      const emailsRes = await fetchWithRetry("https://api.github.com/user/emails", { headers: auth });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
        email = emails.find(e => e.primary && e.verified)?.email ?? email;
      }
    }
  } catch (err) {
    console.error("[GitHub Callback] Could not read the GitHub profile:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordGitHubIdentity(userId, login, email);

    const existing = await prisma.source.findFirst({
      where: { workspaceId, userId, type: PROVIDER, config: { path: ["login"], equals: login } },
      select: { id: true, workspaceId: true, config: true },
    });

    let source: { id: string; workspaceId: string };
    if (existing) {
      const config = (existing.config ?? {}) as Record<string, unknown>;
      source = await prisma.source.update({
        where: { id: existing.id },
        data: {
          accessToken: encrypt(accessToken),
          status: "idle",
          errorMessage: null,
          config: {
            ...config,
            githubUserId,
            scopes,
            webhookSecret: typeof config.webhookSecret === "string" ? config.webhookSecret : encrypt(newWebhookSecret()),
          },
        },
        select: { id: true, workspaceId: true },
      });
    } else {
      await assertWithinLimit(workspaceId, "sources");
      source = await prisma.source.create({
        data: {
          workspaceId,
          userId,
          type: PROVIDER,
          name: `${login} (GitHub)`,
          status: "idle",
          accessToken: encrypt(accessToken),
          refreshToken: null,
          config: {
            login,
            githubUserId,
            selectedRepos: [], // empty = every repository the account can see
            mode: "oauth",
            scopes,
            webhookSecret: encrypt(newWebhookSecret()),
            autoWebhooks: true,
          },
        },
        select: { id: true, workspaceId: true },
      });
    }

    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} GitHub account ${login}`,
      metadata: { provider: PROVIDER, scopes },
      request,
    });
    await enqueueSourceSync(source, "connect", { runAt: new Date(Date.now() + FIRST_SYNC_DELAY_MS) });

    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[GitHub Callback] Could not save the source:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}

/**
 * OAuth `state` for connector sign-in (Slack, Notion, Google, GitHub, Linear…).
 *
 * The state sent to the provider is 32 random bytes, nothing else: no user id, no
 * JWT, nothing that works as a login. Only its sha256 is stored (oauth_states), with
 * the user and workspace that started the flow and a 10-minute expiry. The callback
 * consumes it once and must be completed by the same signed-in user.
 */
import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadRule, teamIdsOf } from "./connector-policy-server";
import { connectBlock } from "./connector-policy";
import { CONNECTOR_TYPES } from "@/app/dashboard/sources/components/catalog";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { sha256 } from "@/lib/rate-limit";

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export type OAuthStateRow = Prisma.OAuthStateGetPayload<object>;

export async function createOAuthState(input: {
  userId: string;
  workspaceId: string;
  provider: string;
  redirectTo?: string | null;
  data?: Prisma.InputJsonValue;
}): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const now = Date.now();
  await prisma.oAuthState.create({
    data: {
      stateHash: sha256(state),
      userId: input.userId,
      workspaceId: input.workspaceId,
      provider: input.provider,
      redirectTo: input.redirectTo ?? null,
      data: input.data ?? {},
      expiresAt: new Date(now + OAUTH_STATE_TTL_MS),
    },
  });
  // Housekeeping: states are useless after they expire.
  prisma.oAuthState
    .deleteMany({ where: { expiresAt: { lt: new Date(now - 24 * 3600_000) } } })
    .catch(() => {});
  return state;
}

/**
 * Verifies a state returned by `provider`, marks it used and returns its row.
 * Returns null when it is unknown, for another provider, expired or already used.
 * The update is atomic, so two requests racing with the same state can't both win.
 */
export async function consumeOAuthState(state: string | null | undefined, provider: string): Promise<OAuthStateRow | null> {
  if (!state || typeof state !== "string" || state.length > 256) return null;
  const stateHash = sha256(state);
  const now = new Date();
  const res = await prisma.oAuthState.updateMany({
    where: { stateHash, provider, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (res.count !== 1) return null;
  return prisma.oAuthState.findUnique({ where: { stateHash } });
}

// ── Route helpers shared by every /api/sources/<provider>/connect and /callback ──

/**
 * A redirect to a page on this site. The Location is a relative path, so it lands
 * on whichever host served the request (production, a preview or localhost)
 * without trusting Host / X-Forwarded-Host headers.
 */
function localRedirect(pathAndQuery: string): NextResponse {
  return new NextResponse(null, { status: 307, headers: { Location: pathAndQuery } });
}

/** Redirect back to the Sources page with `?error=<code>&provider=<provider>` (or other params). */
export function sourcesRedirect(params: Record<string, string>): NextResponse {
  return localRedirect(`/dashboard/sources?${new URLSearchParams(params).toString()}`);
}

function loginRedirect(): NextResponse {
  return localRedirect(`/login?next=${encodeURIComponent("/dashboard/sources")}`);
}

type GateResult =
  | { ok: true; user: Awaited<ReturnType<typeof auth>>["user"] }
  | { ok: false; response: NextResponse };

/** Signed in and allowed to connect sources (sources:write)? Otherwise a redirect to show. */
async function requireSourcesWrite(provider: string): Promise<GateResult> {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    return { ok: true, user };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Forbidden")) {
      return { ok: false, response: sourcesRedirect({ error: "forbidden", provider }) };
    }
    return { ok: false, response: loginRedirect() };
  }
}

/**
 * Start of a connect route: checks the caller and creates the state.
 * On failure returns a redirect to show instead.
 */
export async function beginOAuthConnect(
  provider: string,
  extra: { redirectTo?: string | null; data?: Prisma.InputJsonValue; sourceType?: string } = {}
): Promise<
  | { ok: true; state: string; user: Awaited<ReturnType<typeof auth>>["user"] }
  | { ok: false; response: NextResponse }
> {
  const { sourceType = provider, ...stateExtra } = extra;
  const gate = await requireSourcesWrite(sourceType);
  if (!gate.ok) return gate;
  // The workspace connector policy: an admin may have turned this tool off, kept it to admins or
  // to chosen roles (lib/connector-policy.ts). One check here covers every connector.
  const blocked = CONNECTOR_TYPES.includes(sourceType)
    ? connectBlock(await loadRule(gate.user.workspaceId, sourceType), {
        roleId: gate.user.roleId ?? null,
        teamIds: await teamIdsOf(gate.user.workspaceId, gate.user.id),
        // sources:write was checked just above.
        permissions: [...(Array.isArray(gate.user.workspaceRole?.permissions) ? (gate.user.workspaceRole.permissions as string[]) : []), "sources:write"],
      })
    : null;
  if (blocked) return { ok: false, response: sourcesRedirect({ error: `policy_${blocked}`, provider: sourceType }) };
  const state = await createOAuthState({
    userId: gate.user.id,
    workspaceId: gate.user.workspaceId,
    provider,
    ...stateExtra,
  });
  return { ok: true, state, user: gate.user };
}

/**
 * Start of a callback route. Checks, in order: the provider's own error, the
 * `code` and `state` params, that someone is signed in with sources:write, that
 * the state is valid and unused (it is consumed here), and that it was started
 * by this same user in this same workspace.
 */
export async function verifyOAuthCallback(
  searchParams: URLSearchParams,
  provider: string
): Promise<
  | { ok: true; code: string; userId: string; workspaceId: string; state: OAuthStateRow }
  | { ok: false; response: NextResponse }
> {
  const providerError = searchParams.get("error");
  const code = searchParams.get("code");
  const stateParam = searchParams.get("state");

  if (providerError) {
    // Burn the state so it can't be reused; the outcome doesn't matter.
    await consumeOAuthState(stateParam, provider).catch(() => null);
    return { ok: false, response: sourcesRedirect({ error: "access_denied", provider }) };
  }
  if (!code || !stateParam) {
    return { ok: false, response: sourcesRedirect({ error: "missing_params", provider }) };
  }

  const gate = await requireSourcesWrite(provider);
  if (!gate.ok) return gate;

  const row = await consumeOAuthState(stateParam, provider);
  if (!row) {
    return { ok: false, response: sourcesRedirect({ error: "invalid_state", provider }) };
  }
  if (row.userId !== gate.user.id || row.workspaceId !== gate.user.workspaceId) {
    console.warn(`[OAuth ${provider}] state was started by a different user or workspace; refused`);
    return { ok: false, response: sourcesRedirect({ error: "user_not_found", provider }) };
  }
  return { ok: true, code, userId: row.userId, workspaceId: row.workspaceId, state: row };
}

/**
 * Public API authentication (ENT-11). Requests to /api/v1/* carry an API key:
 *
 *   Authorization: Bearer ck_live_<40 random chars>
 *
 * Keys are created in Settings → API keys by members holding `apikeys:manage`. Only the sha256 of
 * a key is stored (api_keys.key_hash, unique-indexed), plus a short display prefix. A key belongs to
 * a workspace, has scopes, may expire, and can be revoked. Each key is rate-limited on its own.
 *
 *   const { workspace, key } = await authenticateApiKey(request, "search");
 *
 * Throws ApiAuthError (status + machine-readable code) that routes turn into JSON with v1Error.
 *
 * What a key can read: workspace-wide but NOT private. It sees only sources whose visibility is
 * "everyone" and never documents whose ACL is "restricted" (see apiKeyReadScope). It never acts as
 * the person who created it.
 */
import crypto from "crypto";
import { NextResponse } from "next/server";
import type { ApiKey, Workspace } from "@prisma/client";
import { prisma } from "./db";
import { rateLimit } from "./rate-limit";
import { resolveSourceVisibility } from "./source-visibility";

export const API_KEY_SCOPES = ["ask", "search", "documents:read", "sources:read"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
  ask: "Ask questions (POST /api/v1/ask)",
  search: "Search the knowledge base (POST /api/v1/search)",
  "documents:read": "List documents and read their metadata",
  "sources:read": "List connected sources",
};

export const API_KEY_PREFIX = "ck_live_";
const KEY_RANDOM_CHARS = 40;
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/** Characters of the key shown in the UI after it is created. */
const DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 6;

/** Requests per key per minute (override with API_KEY_RATE_LIMIT_PER_MINUTE). */
export function apiKeyRateLimit(): number {
  const n = Number(process.env.API_KEY_RATE_LIMIT_PER_MINUTE);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 60;
}

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && (API_KEY_SCOPES as readonly string[]).includes(value);
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

/** A new random key (uniform base62, rejection-sampled), its hash and display prefix. */
export function generateApiKey(): { rawKey: string; keyHash: string; keyPrefix: string } {
  let body = "";
  while (body.length < KEY_RANDOM_CHARS) {
    for (const byte of crypto.randomBytes(64)) {
      if (byte < 248 && body.length < KEY_RANDOM_CHARS) body += ALPHABET[byte % 62];
    }
  }
  const rawKey = `${API_KEY_PREFIX}${body}`;
  return { rawKey, keyHash: hashApiKey(rawKey), keyPrefix: rawKey.slice(0, DISPLAY_PREFIX_LENGTH) };
}

export function keyScopes(key: Pick<ApiKey, "scopes">): ApiKeyScope[] {
  return Array.isArray(key.scopes) ? (key.scopes as unknown[]).filter(isApiKeyScope) : [];
}

export type ApiAuthErrorCode =
  | "missing_api_key"
  | "invalid_api_key"
  | "revoked_api_key"
  | "expired_api_key"
  | "insufficient_scope"
  | "workspace_unavailable"
  | "rate_limited";

export class ApiAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiAuthErrorCode,
    message: string,
    readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = "ApiAuthError";
  }
}

export interface ApiKeyAuth {
  workspace: Workspace;
  key: ApiKey;
}

/** Bearer token from the Authorization header (only ck_ keys), or null. */
export function bearerApiKey(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return null;
  const token = match[1];
  return token.startsWith("ck_") && token.length <= 200 ? token : null;
}

/** lastUsedAt is written at most this often per key. */
const LAST_USED_RESOLUTION_MS = 60_000;

/**
 * Authenticate an API request and check it holds `scope`. Order: key present → known → not revoked →
 * not expired → workspace active → scope → rate limit. Every failure is an ApiAuthError.
 */
export async function authenticateApiKey(request: Request, scope: ApiKeyScope, now = new Date()): Promise<ApiKeyAuth> {
  const raw = bearerApiKey(request);
  if (!raw) {
    throw new ApiAuthError(401, "missing_api_key", "Send an API key as 'Authorization: Bearer ck_live_…'.");
  }
  const key = await prisma.apiKey.findFirst({ where: { keyHash: hashApiKey(raw) }, include: { workspace: true } });
  if (!key) throw new ApiAuthError(401, "invalid_api_key", "This API key is not valid.");
  if (key.revokedAt) throw new ApiAuthError(401, "revoked_api_key", "This API key has been revoked.");
  if (key.expiresAt && key.expiresAt <= now) throw new ApiAuthError(401, "expired_api_key", "This API key has expired.");
  if (key.workspace.deletionRequestedAt) {
    throw new ApiAuthError(403, "workspace_unavailable", "This workspace is scheduled for deletion; its API is turned off.");
  }
  if (!keyScopes(key).includes(scope)) {
    throw new ApiAuthError(403, "insufficient_scope", `This API key does not have the '${scope}' scope.`);
  }

  const limit = apiKeyRateLimit();
  const rl = await rateLimit({ key: `apikey:${key.id}`, limit, windowSec: 60 });
  if (!rl.success) {
    throw new ApiAuthError(429, "rate_limited", `Rate limit exceeded (${limit} requests per minute per key).`, rl.retryAfterSec || 60);
  }

  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } }).catch(() => {});
  }

  const { workspace, ...rest } = key;
  return { workspace, key: rest as ApiKey };
}

// ─── What a key may read ───────────────────────────────────────────────────

/**
 * Sources an API key may read: those shared with everyone in the workspace. Never private sources
 * (a person's mailbox) and never sources shared only with some roles.
 */
export async function apiKeySourceIds(workspaceId: string): Promise<string[]> {
  const sources = await prisma.source.findMany({
    where: { workspaceId },
    select: { id: true, type: true, config: true },
  });
  return sources.filter((s) => resolveSourceVisibility(s) === "everyone").map((s) => s.id);
}

/**
 * The document-ACL context for an API key: it owns no sources and holds no principals, so restricted
 * documents never match through ownership or email. Routes additionally drop every document whose
 * acl_mode is "restricted" (even ones open to anyone in the workspace), so a key reads only
 * documents that follow their source's visibility.
 */
export function apiKeyAccess(workspaceId: string) {
  return {
    ownedSourceIds: [] as string[],
    principals: { userId: `apikey:${workspaceId}`, emails: [] as string[], domains: [] as string[], externalUsers: [] as { provider: string; id: string }[] },
  };
}

// ─── Responses ─────────────────────────────────────────────────────────────

/** Successful v1 response: `{ "data": … }`. */
export function v1Json<T>(data: T, status = 200, headers?: HeadersInit) {
  return NextResponse.json({ data }, { status, headers });
}

/** Error v1 response: `{ "error": { "code", "message" } }`, with Retry-After for 429. */
export function v1Error(status: number, code: string, message: string, retryAfterSec?: number) {
  const headers: Record<string, string> = {};
  if (retryAfterSec) headers["Retry-After"] = String(retryAfterSec);
  if (status === 401) headers["WWW-Authenticate"] = 'Bearer realm="corely"';
  return NextResponse.json({ error: { code, message } }, { status, headers });
}

/** Turn anything a v1 handler throws into a JSON error (never leaks internals). */
export function v1HandleError(err: unknown, route: string) {
  if (err instanceof ApiAuthError) return v1Error(err.status, err.code, err.message, err.retryAfterSec);
  console.error(`[api/v1] ${route} failed:`, err instanceof Error ? err.name : "error");
  return v1Error(500, "internal_error", "Something went wrong. Try again in a moment.");
}

/**
 * Who is asking? Maps a Slack or Teams user to a Noviant user (C8).
 *
 * Order of evidence:
 *  1. An ExternalIdentity row (provider "slack" + Slack user id, or provider "microsoft" + Entra
 *     object id). Created when the person connected the tool through OAuth, completed a bot
 *     account link, or was matched by email before.
 *  2. Their email in the chat tool (Slack profile email, Teams email/UPN) equal to the email of an
 *     ACTIVE member of a candidate workspace. The match is saved as an ExternalIdentity, never
 *     moving one that already belongs to someone else.
 *  3. Otherwise unknown: the bot sends the person a private link (createLinkToken) and they sign in
 *     to Noviant to bind the account themselves.
 *
 * The answer then runs with that user's access in that workspace (their role there, their visible
 * sources, their document principals), never the installer's.
 *
 * Link tokens: 32 random bytes (base64url), unguessable; only the sha256 is stored (oauth_states,
 * provider "bot-link:<provider>"), they expire after 15 minutes and are consumed atomically once.
 * The token is only ever delivered privately (Slack ephemeral message or DM, Teams 1:1 chat).
 */
import { randomBytes } from "crypto";
import { prisma } from "@/lib/db";
import { sha256 } from "@/lib/rate-limit";
import { userInWorkspace, type SessionUser } from "@/lib/session";
import { normalizeEmail } from "@/lib/document-access";

export type BotIdentityProvider = "slack" | "microsoft";

export const LINK_TOKEN_TTL_MS = 15 * 60_000;
const LINK_PROVIDER_PREFIX = "bot-link:";

export interface ResolvedAsker {
  /** The Noviant user as seen inside `workspaceId` (role, permissions of that membership). */
  user: SessionUser;
  workspaceId: string;
  /** How the person was recognised. */
  via: "identity" | "email";
}

async function loadActiveUser(userId: string): Promise<SessionUser | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { workspace: true, workspaceRole: true } });
  return user && user.status === "active" ? user : null;
}

/** The user inside the first candidate workspace they are an active member of. */
async function inFirstWorkspace(user: SessionUser, workspaceIds: string[]): Promise<{ user: SessionUser; workspaceId: string } | null> {
  for (const workspaceId of workspaceIds) {
    const scoped = await userInWorkspace(user, workspaceId);
    if (scoped) return { user: scoped, workspaceId };
  }
  return null;
}

/** Active member of `workspaceId` with this email (home workspace or membership). */
async function memberIdByEmail(workspaceId: string, email: string): Promise<string | null> {
  const user = await prisma.user.findFirst({
    where: {
      email: { equals: email, mode: "insensitive" },
      status: "active",
      OR: [{ workspaceId, memberships: { none: {} } }, { memberships: { some: { workspaceId, status: "active" } } }],
    },
    select: { id: true },
  });
  return user?.id ?? null;
}

/**
 * Links (provider, externalId) to `userId`. Never re-points an identity that belongs to someone
 * else ("conflict"): that person must remove it from their profile first.
 */
export async function linkBotIdentity(input: {
  userId: string;
  provider: BotIdentityProvider;
  externalId: string;
  email?: string | null;
}): Promise<"created" | "updated" | "unchanged" | "conflict"> {
  const externalId = input.externalId.trim();
  if (!externalId) return "unchanged";
  const email = normalizeEmail(input.email);
  const key = { provider_externalId: { provider: input.provider, externalId } };
  const existing = await prisma.externalIdentity.findUnique({ where: key, select: { userId: true, email: true } });
  if (existing) {
    if (existing.userId !== input.userId) return "conflict";
    if (email && email !== existing.email) {
      await prisma.externalIdentity.update({ where: key, data: { email } });
      return "updated";
    }
    return "unchanged";
  }
  try {
    await prisma.externalIdentity.create({ data: { userId: input.userId, provider: input.provider, externalId, email } });
    return "created";
  } catch {
    // Created concurrently: re-check who owns it.
    const now = await prisma.externalIdentity.findUnique({ where: key, select: { userId: true } });
    return now?.userId === input.userId ? "unchanged" : "conflict";
  }
}

/**
 * The Noviant user behind a chat-tool account, inside the first of `workspaceIds` (in order) they
 * are an active member of. Null when unknown or not a member of any candidate workspace.
 */
export async function resolveAsker(input: {
  provider: BotIdentityProvider;
  externalId: string;
  workspaceIds: string[];
  /** Looked up only when no identity is linked (e.g. Slack users.info). */
  email?: string | null | (() => Promise<string | null>);
}): Promise<ResolvedAsker | null> {
  if (!input.externalId || input.workspaceIds.length === 0) return null;
  const identity = await prisma.externalIdentity.findUnique({
    where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
    select: { userId: true },
  });
  if (identity) {
    const user = await loadActiveUser(identity.userId);
    const scoped = user ? await inFirstWorkspace(user, input.workspaceIds) : null;
    // A linked identity is authoritative: no email fallback to a different person.
    return scoped ? { ...scoped, via: "identity" } : null;
  }

  const rawEmail = typeof input.email === "function" ? await input.email().catch(() => null) : input.email;
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  for (const workspaceId of input.workspaceIds) {
    const userId = await memberIdByEmail(workspaceId, email);
    if (!userId) continue;
    const user = await loadActiveUser(userId);
    const scoped = user ? await userInWorkspace(user, workspaceId) : null;
    if (!scoped) continue;
    const linked = await linkBotIdentity({ userId, provider: input.provider, externalId: input.externalId, email });
    if (linked === "conflict") return null;
    return { user: scoped, workspaceId, via: "email" };
  }
  return null;
}

// ── Link tokens ──────────────────────────────────────────────────────────────

export interface LinkTokenData {
  provider: BotIdentityProvider;
  externalId: string;
  /** Shown on the confirmation screen ("@jane in Acme Slack"). */
  displayName: string | null;
  teamName: string | null;
  email: string | null;
  /** Slack: the Noviant workspace the Slack team is connected to; the linker must be a member. */
  workspaceId: string | null;
  /** Teams: the Entra tenant the account belongs to. */
  tenantId: string | null;
}

function linkProvider(provider: BotIdentityProvider): string {
  return `${LINK_PROVIDER_PREFIX}${provider}`;
}

const LINK_PROVIDERS = [linkProvider("slack"), linkProvider("microsoft")];

/** A new single-use link token for this chat-tool account. */
export async function createLinkToken(data: LinkTokenData, now = Date.now()): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await prisma.oAuthState.create({
    data: {
      stateHash: sha256(token),
      userId: null,
      workspaceId: data.workspaceId,
      provider: linkProvider(data.provider),
      data: { ...data },
      expiresAt: new Date(now + LINK_TOKEN_TTL_MS),
    },
  });
  return token;
}

function isTokenShape(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(token);
}

function toLinkData(row: { data: unknown }): LinkTokenData | null {
  const d = (row.data ?? {}) as Partial<LinkTokenData>;
  if ((d.provider !== "slack" && d.provider !== "microsoft") || typeof d.externalId !== "string" || !d.externalId) return null;
  return {
    provider: d.provider,
    externalId: d.externalId,
    displayName: typeof d.displayName === "string" ? d.displayName : null,
    teamName: typeof d.teamName === "string" ? d.teamName : null,
    email: typeof d.email === "string" ? d.email : null,
    workspaceId: typeof d.workspaceId === "string" ? d.workspaceId : null,
    tenantId: typeof d.tenantId === "string" ? d.tenantId : null,
  };
}

/** What a still-valid token would link, without using it (for the confirmation screen). */
export async function peekLinkToken(token: unknown): Promise<(LinkTokenData & { expiresAt: Date }) | null> {
  if (!isTokenShape(token)) return null;
  const row = await prisma.oAuthState.findUnique({ where: { stateHash: sha256(token) } });
  if (!row || !LINK_PROVIDERS.includes(row.provider) || row.consumedAt || row.expiresAt <= new Date()) return null;
  const data = toLinkData(row);
  return data ? { ...data, expiresAt: row.expiresAt } : null;
}

/** Uses the token (atomically, once). Null when unknown, expired or already used. */
export async function consumeLinkToken(token: unknown): Promise<LinkTokenData | null> {
  if (!isTokenShape(token)) return null;
  const stateHash = sha256(token);
  const now = new Date();
  const res = await prisma.oAuthState.updateMany({
    where: { stateHash, provider: { in: LINK_PROVIDERS }, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (res.count !== 1) return null;
  const row = await prisma.oAuthState.findUnique({ where: { stateHash } });
  return row ? toLinkData(row) : null;
}

/** Where the person confirms a link (the dashboard asks them to sign in first). */
export function linkPath(token: string): string {
  return `/dashboard/settings/workspace?botLink=${encodeURIComponent(token)}#corely-bots`;
}

/**
 * The end of the Asana / Dropbox / Box OAuth callbacks, after the code exchange: store the encrypted
 * tokens on this person's source for that account (reconnecting updates it in place), enforce the plan's
 * source limit for new sources, audit, and queue the first sync. Mirrors app/api/sources/linear/callback.
 */
import type { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { tokenColumns, type OAuthProviderConfig, type TokenResponse } from "./asana-dropbox-box-oauth";

export interface ConnectedAccount {
  provider: OAuthProviderConfig;
  workspaceId: string;
  userId: string;
  /** Config key that identifies the provider account, e.g. "dropboxAccountId". */
  accountKey: string;
  accountId: string;
  /** Source name, e.g. the account email or team name. */
  name: string;
  token: TokenResponse;
  /** Extra config written on every connect (account name, email, team…). */
  config: Record<string, unknown>;
  request: NextRequest;
}

/** Create or update the source. Throws LimitExceededError when a new source would exceed the plan. */
export async function saveConnectedSource(input: ConnectedAccount): Promise<{ id: string; workspaceId: string; reconnected: boolean }> {
  const type = input.provider.id;
  const mine = await prisma.source.findMany({
    where: { workspaceId: input.workspaceId, userId: input.userId, type },
    select: { id: true, config: true },
  });
  const accountOf = (config: unknown) => (config as Record<string, unknown> | null)?.[input.accountKey];
  const existing = mine.find(s => accountOf(s.config) === input.accountId) ?? mine.find(s => !accountOf(s.config));

  const columns = tokenColumns(input.token);
  let source: { id: string; workspaceId: string };
  if (existing) {
    source = await prisma.source.update({
      where: { id: existing.id },
      data: {
        ...columns,
        // A token response without a refresh token means a long-lived token: drop any stale one.
        refreshToken: columns.refreshToken ?? null,
        name: input.name,
        status: "idle",
        errorMessage: null,
        config: { ...((existing.config ?? {}) as Record<string, unknown>), ...input.config, [input.accountKey]: input.accountId } as Prisma.InputJsonObject,
      },
      select: { id: true, workspaceId: true },
    });
  } else {
    await assertWithinLimit(input.workspaceId, "sources");
    source = await prisma.source.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.userId,
        type,
        name: input.name,
        status: "idle",
        itemsIndexed: 0,
        ...columns,
        config: { ...input.config, [input.accountKey]: input.accountId } as Prisma.InputJsonObject,
      },
      select: { id: true, workspaceId: true },
    });
  }

  await logAudit({
    workspaceId: input.workspaceId,
    userId: input.userId,
    action: existing ? "source.reconnect" : "source.connect",
    targetType: "source",
    targetId: source.id,
    details: `${existing ? "Reconnected" : "Connected"} ${input.provider.label} account ${input.name}`,
    metadata: { provider: type, refreshable: Boolean(input.token.refresh_token) },
    request: input.request,
  });
  await enqueueSourceSync(source, "connect");
  return { ...source, reconnected: Boolean(existing) };
}

/** Upsert the connecting person's identity in the tool (matches restricted documents to them). */
export async function recordExternalIdentity(provider: string, userId: string, externalId: string, email?: string | null): Promise<void> {
  if (!externalId) return;
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider, externalId } },
    create: { userId, provider, externalId, email: email?.toLowerCase() ?? null },
    update: { userId, ...(email ? { email: email.toLowerCase() } : {}) },
  });
}

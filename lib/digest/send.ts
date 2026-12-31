/**
 * Sending digests: one email + one in-app notification per person and workspace when it is due.
 *
 *   digest.dispatch  daily at 07:40 UTC (self-rescheduling): finds who is due and queues digest.send
 *   digest.send      builds, sends (lib/email) and notifies one person for one workspace
 *
 * Preferences are written with jsonb_set so other User.preferences keys (theme, last workspace…)
 * are never overwritten by a concurrent save.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { sendEmail } from "@/lib/email";
import { createNotification } from "@/lib/notifications";
import { buildDigest, type Digest } from "./build";
import { isDigestDue, readDigestPreferences, type DigestPreferences, type DigestFrequency, type DigestSection } from "./prefs";
import { renderDigestEmail } from "./render";
import { createUnsubscribeToken } from "./token";

export function unsubscribeUrl(userId: string): string {
  return appUrl(`/api/digest/unsubscribe?token=${encodeURIComponent(createUnsubscribeToken(userId))}`);
}

/** Merges a change into User.preferences.digest without touching other preference keys. */
export async function saveDigestPreferences(userId: string, patch: { frequency?: DigestFrequency; sections?: Partial<Record<DigestSection, boolean>> }): Promise<DigestPreferences> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
  const current = readDigestPreferences(user?.preferences);
  const next = {
    frequency: patch.frequency ?? current.frequency,
    sections: { ...current.sections, ...(patch.sections ?? {}) },
  };
  await prisma.$executeRaw`
    UPDATE users SET preferences = jsonb_set(
      COALESCE(preferences, '{}'::jsonb), '{digest}',
      COALESCE(preferences->'digest', '{}'::jsonb) || ${JSON.stringify(next)}::jsonb, true)
    WHERE id = ${userId}::uuid`;
  return { ...current, ...next };
}

async function markSent(userId: string, workspaceId: string, at: Date) {
  await prisma.$executeRaw`
    UPDATE users SET preferences = jsonb_set(
      jsonb_set(
        jsonb_set(COALESCE(preferences, '{}'::jsonb), '{digest}', COALESCE(preferences->'digest', '{}'::jsonb), true),
        '{digest,lastSent}', COALESCE(preferences->'digest'->'lastSent', '{}'::jsonb), true),
      ARRAY['digest', 'lastSent', ${workspaceId}::text], to_jsonb(${at.toISOString()}::text), true)
    WHERE id = ${userId}::uuid`;
}

export type SendOutcome =
  | { status: "sent"; digest: Digest; delivered: boolean }
  | { status: "skipped"; reason: string; digest?: Digest }
  | { status: "failed"; reason: string; digest?: Digest };

/**
 * Builds and sends one digest. `preview`: send even when empty or not due, mark the subject as a
 * preview and leave lastSent alone.
 */
export async function sendDigest(userId: string, workspaceId: string, options: { preview?: boolean; now?: Date } = {}): Promise<SendOutcome> {
  const now = options.now ?? new Date();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
  if (!user) return { status: "skipped", reason: "user not found" };
  const prefs = readDigestPreferences(user.preferences);
  if (!options.preview && !isDigestDue(prefs, workspaceId, now)) return { status: "skipped", reason: "not due" };

  const digest = await buildDigest(userId, workspaceId, prefs, { now });
  if (!digest) return { status: "skipped", reason: "not an active member of this workspace" };
  if (!options.preview && digest.total === 0) {
    await markSent(userId, workspaceId, now);
    return { status: "skipped", reason: "nothing new", digest };
  }

  const email = renderDigestEmail(digest, unsubscribeUrl(userId), { preview: options.preview });
  const result = await sendEmail({ to: digest.recipient.email, ...email });
  if (!result.success) return { status: "failed", reason: result.error.message, digest };

  if (!options.preview) {
    await markSent(userId, workspaceId, now);
    await createNotification({
      workspaceId,
      userId,
      title: "Your Noviant digest",
      message: `${digest.total} update${digest.total === 1 ? "" : "s"}: decisions, risks and questions since ${digest.since.toISOString().slice(0, 10)}.`,
      iconType: "Sparkles",
      link: "/dashboard/insights",
    });
  }
  return { status: "sent", digest, delivered: result.delivered };
}

/** Who should get a digest now: active members whose preference is due. */
export async function dueRecipients(now = new Date(), limit = 5000): Promise<Array<{ userId: string; workspaceId: string }>> {
  const memberships = await prisma.membership.findMany({
    where: { status: "active", user: { status: { not: "deactivated" } } },
    select: { userId: true, workspaceId: true, user: { select: { preferences: true } } },
    take: limit,
  });
  const legacy = await prisma.user.findMany({
    where: { status: { not: "deactivated" }, memberships: { none: {} } },
    select: { id: true, workspaceId: true, preferences: true },
    take: limit,
  });
  const rows: Array<{ userId: string; workspaceId: string; preferences: Prisma.JsonValue }> = [
    ...memberships.map((m) => ({ userId: m.userId, workspaceId: m.workspaceId, preferences: m.user.preferences })),
    ...legacy.map((u) => ({ userId: u.id, workspaceId: u.workspaceId, preferences: u.preferences })),
  ];
  return rows.filter((r) => isDigestDue(readDigestPreferences(r.preferences), r.workspaceId, now)).map(({ userId, workspaceId }) => ({ userId, workspaceId }));
}

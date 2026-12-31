/**
 * Data exports (ENT-18, GDPR art. 15/20). Built by the `export.build` job into a ZIP of JSON files.
 *
 * scope "user": any member, their own data in the workspace — profile, workspace memberships,
 *   sign-in sessions, connected-account identities, the chats they started (with messages), memories
 *   they wrote, notifications addressed to them, sources they connected (names only) and their own
 *   audit trail.
 * scope "workspace": admins (settings:manage) — everything in the workspace EXCEPT secrets and tokens
 *   (OAuth tokens, password hashes, MFA secrets, API key hashes, SSO client secrets, SCIM token
 *   hashes, domain verification tokens) and EXCEPT content the requesting admin may not read in the
 *   app: documents of private sources and restricted documents are summarised as counts, and other
 *   people's private chats are counted, not exported. Exporting never widens what a person can read.
 *
 * Finished files are stored by lib/compliance/storage.ts and expire after 7 days.
 */
import JSZip from "jszip";
import { prisma } from "@/lib/db";
import { getDocumentAccessContext, documentAclWhere } from "@/lib/document-access";
import { canReadSource, readerOf } from "@/lib/source-access";
import { EXPORT_TTL_DAYS } from "./retention";

/** Keys that never leave Noviant in an export, at any depth of a JSON blob (settings, config, metadata). */
const SECRET_KEY_RE = /(secret|token|password|passwd|credential|private.?key|api.?key|key.?hash|client.?secret|signing|webhook.?key|refresh|cookie|session.?id|recovery.?code)/i;

/** Deep copy of a JSON value with secret-looking keys removed. */
export function stripSecrets(value: unknown, depth = 0): unknown {
  if (depth > 20 || value === null || value === undefined) return value ?? null;
  if (Array.isArray(value)) return value.map((v) => stripSecrets(v, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) continue;
      out[k] = stripSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

const json = (v: unknown) => JSON.stringify(v, null, 2);
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

function authoredMemoryWhere(workspaceId: string, user: { id: string; name: string | null; email: string }) {
  const names = [user.email, user.name].filter((n): n is string => !!n && n.trim().length > 0);
  return {
    workspaceId,
    OR: [
      // Memories record their author (OrgMemory.authorId): typed in Memory/Projects, saved from Ask or a workflow.
      { authorId: user.id },
      // Legacy hand-written rows from before authorId: the author was stored as their name or email.
      { authorId: null, sourceDocumentId: null, sourceName: { in: names } },
    ],
  };
}

const userSafeSelect = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  role: true,
  status: true,
  preferences: true,
  createdAt: true,
  lastLoginAt: true,
  passwordChangedAt: true,
  mfaEnabledAt: true,
  deactivatedAt: true,
  workspaceRole: { select: { id: true, name: true } },
} as const;

/** ZIP of one person's data in one workspace. */
export async function buildUserExport(workspaceId: string, userId: string): Promise<Buffer> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userSafeSelect });
  if (!user) throw new Error("User not found");
  const [memberships, sessions, identities, chats, memories, notifications, sources, audit, workspace] = await Promise.all([
    prisma.membership.findMany({
      where: { userId },
      select: { workspaceId: true, status: true, createdAt: true, workspace: { select: { name: true } }, role: { select: { name: true } } },
    }),
    prisma.session.findMany({
      where: { userId, workspaceId },
      select: { createdAt: true, expiresAt: true, lastSeenAt: true, revokedAt: true, userAgent: true, ip: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.externalIdentity.findMany({ where: { userId }, select: { provider: true, externalId: true, email: true, createdAt: true } }),
    prisma.chatSession.findMany({
      where: { workspaceId, userId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        title: true,
        visibility: true,
        createdAt: true,
        updatedAt: true,
        messages: { orderBy: { createdAt: "asc" }, select: { id: true, sender: true, text: true, sources: true, feedback: true, feedbackReason: true, createdAt: true } },
      },
    }),
    prisma.orgMemory.findMany({
      where: authoredMemoryWhere(workspaceId, user),
      select: { id: true, category: true, type: true, title: true, content: true, badges: true, projectId: true, occurredAt: true, createdAt: true },
    }),
    prisma.notification.findMany({
      where: { workspaceId, userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, message: true, link: true, isRead: true, createdAt: true },
    }),
    prisma.source.findMany({
      where: { workspaceId, userId },
      select: { id: true, type: true, name: true, status: true, createdAt: true, lastSyncedAt: true, itemsIndexed: true },
    }),
    prisma.auditLog.findMany({
      where: { workspaceId, userId },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, action: true, details: true, targetType: true, targetId: true, ipAddress: true, userAgent: true },
    }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true } }),
  ]);

  const zip = new JSZip();
  zip.file(
    "README.txt",
    `Your Noviant data from the workspace "${workspace?.name ?? workspaceId}", exported ${new Date().toISOString()}.\n` +
      `Files are JSON. Chats include every message. Indexed documents from connected tools are not personal exports; ` +
      `ask a workspace admin for a workspace export.\n`
  );
  zip.file("profile.json", json(stripSecrets(user)));
  zip.file("workspaces.json", json(memberships.map((m) => ({ workspaceId: m.workspaceId, workspace: m.workspace.name, role: m.role?.name ?? null, status: m.status, joinedAt: m.createdAt }))));
  zip.file("sessions.json", json(sessions));
  zip.file("connected-accounts.json", json(identities));
  zip.file("chats.json", json(chats.map((c) => ({ ...c, messages: c.messages.map((m) => ({ ...m, sources: stripSecrets(m.sources) })) }))));
  zip.file("memories.json", json(memories));
  zip.file("notifications.json", json(notifications));
  zip.file("sources.json", json(sources));
  zip.file("activity.json", json(audit));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

const DOC_BATCH = 500;

/** ZIP of a whole workspace for an admin (see the file comment for what is left out). */
export async function buildWorkspaceExport(workspaceId: string, requesterId: string): Promise<Buffer> {
  const requester = await prisma.user.findUnique({ where: { id: requesterId }, include: { workspaceRole: true } });
  if (!requester) throw new Error("Requester not found");
  // Act in this workspace with the requester's role there.
  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId: requesterId, workspaceId } },
    include: { role: true },
  });
  const actor = {
    id: requester.id,
    workspaceId,
    roleId: membership ? membership.roleId : requester.roleId,
    workspaceRole: membership ? membership.role : requester.workspaceRole,
  };
  const permissions = (actor.workspaceRole?.permissions as unknown[]) ?? [];
  const canReadAudit = Array.isArray(permissions) && permissions.includes("audit:read");

  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) throw new Error("Workspace not found");
  const zip = new JSZip();
  const omitted: Record<string, unknown> = {};

  zip.file(
    "workspace.json",
    json(
      stripSecrets({
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        plan: workspace.plan,
        planStatus: workspace.planStatus,
        logoUrl: workspace.logoUrl,
        settings: workspace.settings,
        createdAt: workspace.createdAt,
        deletionScheduledFor: workspace.deletionScheduledFor,
      })
    )
  );

  const [roles, memberships, legacyUsers, teams, projects, links, workflows, activities, insights, actions, snapshots, apiKeys, sso, domains, scim, notifications, usage] =
    await Promise.all([
      prisma.workspaceRole.findMany({ where: { workspaceId }, select: { id: true, name: true, description: true, permissions: true, createdAt: true } }),
      prisma.membership.findMany({ where: { workspaceId }, select: { userId: true, roleId: true, status: true, createdAt: true, user: { select: userSafeSelect } } }),
      prisma.user.findMany({ where: { workspaceId, memberships: { none: {} } }, select: userSafeSelect }),
      prisma.team.findMany({ where: { workspaceId }, include: { users: { select: { id: true } } } }),
      prisma.project.findMany({ where: { workspaceId } }),
      prisma.projectSourceLink.findMany({ where: { project: { workspaceId } } }),
      prisma.workflow.findMany({ where: { workspaceId } }),
      prisma.workflowActivity.findMany({ where: { workspaceId } }),
      prisma.dashboardInsight.findMany({ where: { workspaceId } }),
      prisma.dashboardAction.findMany({ where: { workspaceId } }),
      prisma.memorySnapshot.findMany({ where: { workspaceId } }),
      prisma.apiKey.findMany({ where: { workspaceId }, select: { id: true, name: true, keyPrefix: true, scopes: true, createdById: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } }),
      prisma.ssoConnection.findMany({ where: { workspaceId }, select: { id: true, type: true, name: true, enabled: true, enforce: true, jitProvisioning: true, issuer: true, samlEntityId: true, samlSsoUrl: true, createdAt: true } }),
      prisma.verifiedDomain.findMany({ where: { workspaceId }, select: { domain: true, verifiedAt: true, createdAt: true } }),
      prisma.scimToken.findMany({ where: { workspaceId }, select: { id: true, name: true, createdAt: true, lastUsedAt: true, revokedAt: true } }),
      prisma.notification.findMany({ where: { workspaceId, userId: null }, select: { id: true, title: true, message: true, link: true, createdAt: true } }),
      prisma.llmUsage.findMany({ where: { workspaceId }, select: { userId: true, feature: true, model: true, inputTokens: true, outputTokens: true, costUsd: true, createdAt: true } }),
    ]);

  zip.file("roles.json", json(roles));
  zip.file(
    "members.json",
    json([
      ...memberships.map((m) => ({ ...stripSecrets(m.user) as object, roleId: m.roleId, membershipStatus: m.status, joinedAt: m.createdAt })),
      ...legacyUsers.map((u) => stripSecrets(u)),
    ])
  );
  zip.file("teams.json", json(teams.map((t) => ({ ...t, users: t.users.map((u) => u.id) }))));
  zip.file("projects.json", json(projects));
  zip.file("project-source-links.json", json(links));
  zip.file("workflows.json", json(workflows));
  zip.file("workflow-activity.json", json(activities));
  zip.file("insights.json", json({ insights, actions, memorySnapshots: snapshots }));
  zip.file("api-keys.json", json(apiKeys));
  zip.file("security.json", json({ ssoConnections: sso, verifiedDomains: domains, scimTokens: scim }));
  zip.file("announcements.json", json(notifications));
  zip.file("ai-usage.jsonl", jsonl(usage));

  // Sources: never tokens; config with secret-looking keys removed.
  const sources = await prisma.source.findMany({
    where: { workspaceId },
    select: { id: true, userId: true, type: true, name: true, status: true, config: true, createdAt: true, lastSyncedAt: true, itemsIndexed: true, scheduleEnabled: true, syncIntervalMinutes: true },
  });
  const reader = readerOf(actor);
  const readable = sources.filter((s) => canReadSource(reader, s));
  const unreadable = sources.filter((s) => !canReadSource(reader, s));
  zip.file("sources.json", json(sources.map((s) => ({ ...s, config: stripSecrets(s.config), contentIncluded: readable.includes(s) }))));
  if (unreadable.length) {
    const counts = await prisma.document.groupBy({ by: ["sourceId"], where: { sourceId: { in: unreadable.map((s) => s.id) } }, _count: { _all: true } });
    omitted.privateSources = unreadable.map((s) => ({
      sourceId: s.id,
      type: s.type,
      name: s.name,
      documents: counts.find((c) => c.sourceId === s.id)?._count._all ?? 0,
      reason: "Private or shared with other roles: you can't read it in Noviant, so it isn't exported.",
    }));
  }

  // Documents the requester may open, in batches (content included; chunks/embeddings are derived and skipped).
  const ctx = await getDocumentAccessContext(actor);
  let cursor: string | null = null;
  const docLines: string[] = [];
  let exportedDocs = 0;
  for (;;) {
    const batch: Array<{ id: string; sourceId: string; externalId: string; title: string; fileType: string | null; url: string | null; rawContent: string | null; metadata: unknown; aclMode: string; sourceUpdatedAt: Date | null; indexedAt: Date | null; updatedAt: Date }> =
      await prisma.document.findMany({
        where: { AND: [documentAclWhere(ctx), cursor ? { id: { gt: cursor } } : {}] },
        orderBy: { id: "asc" },
        take: DOC_BATCH,
        select: { id: true, sourceId: true, externalId: true, title: true, fileType: true, url: true, rawContent: true, metadata: true, aclMode: true, sourceUpdatedAt: true, indexedAt: true, updatedAt: true },
      });
    if (batch.length === 0) break;
    for (const d of batch) docLines.push(JSON.stringify({ ...d, metadata: stripSecrets(d.metadata) }));
    exportedDocs += batch.length;
    cursor = batch[batch.length - 1].id;
    if (batch.length < DOC_BATCH) break;
  }
  zip.file("documents.jsonl", docLines.join("\n") + (docLines.length ? "\n" : ""));
  const readableDocTotal = await prisma.document.count({ where: { workspaceId, sourceId: { in: ctx.sourceIds } } });
  if (readableDocTotal > exportedDocs) {
    omitted.restrictedDocuments = { count: readableDocTotal - exportedDocs, reason: "Restricted in their source tool to people other than you." };
  }

  // Memories: hand-written ones, and ones drawn from documents the requester may read.
  const memories = await prisma.orgMemory.findMany({
    where: { workspaceId, OR: [{ sourceDocumentId: null }, { sourceDocument: { sourceId: { in: ctx.sourceIds } } }] },
  });
  zip.file("memories.json", json(memories));

  // Chats: shared ones and the requester's own. Others' private chats are counted only.
  const chats = await prisma.chatSession.findMany({
    where: { workspaceId, OR: [{ visibility: "workspace" }, { userId: requesterId }] },
    orderBy: { createdAt: "asc" },
    include: { messages: { orderBy: { createdAt: "asc" }, select: { id: true, sender: true, text: true, sources: true, feedback: true, createdAt: true } } },
  });
  zip.file("chats.json", json(chats));
  const privateChats = await prisma.chatSession.count({ where: { workspaceId, visibility: { not: "workspace" }, NOT: { userId: requesterId } } });
  if (privateChats > 0) omitted.privateChats = { count: privateChats, reason: "Private conversations of other members." };

  if (canReadAudit) {
    const audit = await prisma.auditLog.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, createdAt: true, userId: true, action: true, details: true, targetType: true, targetId: true, ipAddress: true, userAgent: true, prevHash: true, hash: true },
    });
    zip.file("audit-log.jsonl", jsonl(audit));
  } else {
    omitted.auditLog = { reason: "You don't have audit:read." };
  }

  zip.file(
    "manifest.json",
    json({
      kind: "corely-workspace-export",
      version: 1,
      workspaceId,
      exportedAt: new Date().toISOString(),
      requestedBy: requesterId,
      excluded: [
        "OAuth access and refresh tokens",
        "password hashes, MFA secrets and recovery codes",
        "API key hashes, SCIM token hashes, SSO client secrets, domain verification tokens",
        "document chunks and embeddings (derived from documents.jsonl)",
      ],
      omitted,
    })
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export function exportExpiry(now = new Date()): Date {
  return new Date(now.getTime() + EXPORT_TTL_DAYS * 86_400_000);
}

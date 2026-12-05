import { prisma } from "@/lib/db";
import { generateDynamicInsights, type Insight } from "@/lib/insights-generator";
import { hasPermission, Permissions } from "@/lib/rbac";
import { canManageSource, getVisibleSourceIds } from "@/lib/source-access";
import { chatReadWhere } from "@/lib/chat-access";
import { sanitizeNotificationText } from "@/app/api/notifications/sanitize";
import { activeMemberWhere } from "@/app/api/workspace/members/helpers";
import { documentAclWhere, getDocumentAccessContext } from "@/lib/document-access";
import { questionsFromDocuments, type HomeSuggestion } from "@/lib/first-run";

export type { HomeSuggestion };

// Server-only helper. It builds everything the dashboard home shows from real
// database rows. Both app/dashboard/page.tsx and GET /api/dashboard use it.

export const DATE_RANGES = ["Today", "This Week", "This Month", "All Time"] as const;
export type DateRange = (typeof DATE_RANGES)[number];

// Plain words for the window each range really covers. Shown under the tiles.
export const DATE_RANGE_WINDOW: Record<DateRange, string> = {
  "Today": "Last 24 hours",
  "This Week": "Last 7 days",
  "This Month": "Last 30 days",
  "All Time": "All time",
};

// One row in the home activity feed.
export interface ActivityItem {
  id: string;
  title: string;
  desc: string;
  // ISO time of the real event.
  time: string;
  // Source type (for a logo) or a lucide icon name. One or the other.
  source?: string;
  iconType?: string;
  // Page the row opens when clicked.
  href: string;
}

// The signal fields the home panel reads (lib/insights-generator.ts builds them).
export type HomeInsight = Insight;

// One step of the getting-started checklist. "done" always comes from real rows.
export interface OnboardingStep {
  id: "connect" | "sync" | "ask" | "project" | "invite";
  title: string;
  desc: string;
  done: boolean;
  href: string;
  // False when the user's role can't do this step; the UI then says who can.
  allowed: boolean;
}

// A question from a conversation the user can open (their own or a shared one), newest first.
export interface RecentQuestion {
  id: string;
  text: string;
  chatTitle: string;
  sessionId: string;
  createdAt: string;
}

// One connected source as Home lists it.
export interface HomeSource {
  id: string;
  name: string;
  type: string;
  status: string;
  lastSyncedAt: string | null;
  itemsIndexed: number;
  /** Documents from this source in Corely's index (what the plan's document limit counts). */
  documents: number;
}

// Where a notification without its own link should take the user.
function notificationHref(link: string | null, iconType: string): string {
  if (link && link.startsWith("/")) return link;
  if (iconType === "UserPlus") return "/dashboard/teams";
  if (iconType === "Database" || iconType === "AlertTriangle") return "/dashboard/sources";
  return "/dashboard/notifications";
}

// Suggested questions for the Ask box, picked from the tools that are really connected.
const QUESTIONS_BY_SOURCE: Record<string, string> = {
  github: "What changed in our GitHub repositories this week?",
  slack: "What decisions were made in Slack recently?",
  notion: "Summarize our most recent Notion pages",
  google_drive: "Find the latest planning document in Google Drive",
  gmail: "Summarize the important emails from this week",
  linear: "Which Linear issues are still open for the current cycle?",
};
const GENERIC_QUESTIONS = [
  "What are the main projects we're working on?",
  "What decisions were made in the last two weeks?",
  "Who owns our onboarding process?",
];

/**
 * Suggested questions: ones written from the user's own recent documents first (guided first run),
 * then questions about the connected tools, then general ones, up to four.
 */
function suggestedQuestions(types: string[], fromContent: HomeSuggestion[]): HomeSuggestion[] {
  const picked: HomeSuggestion[] = fromContent.slice(0, 4);
  const has = (text: string) => picked.some((p) => p.text === text);
  for (const t of types) {
    if (picked.length >= 3) break;
    const q = QUESTIONS_BY_SOURCE[t];
    if (q && !has(q)) picked.push({ text: q, source: t });
  }
  for (const q of GENERIC_QUESTIONS) {
    if (picked.length >= 4) break;
    if (!has(q)) picked.push({ text: q, source: null });
  }
  return picked.slice(0, 4);
}

/** Recent documents the user may open, newest first, for questions drawn from their own content. */
async function recentReadableDocuments(accessUser: Parameters<typeof getDocumentAccessContext>[0]) {
  const ctx = await getDocumentAccessContext(accessUser);
  if (ctx.sourceIds.length === 0) return [];
  const rows = await prisma.document.findMany({
    where: { AND: [documentAclWhere(ctx), { indexStatus: "indexed" }] },
    orderBy: [{ sourceUpdatedAt: { sort: "desc", nulls: "last" } }, { indexedAt: "desc" }],
    take: 40,
    select: { title: true, fileType: true, source: { select: { type: true } } },
  });
  return rows.map((r) => ({ title: r.title, fileType: r.fileType, sourceType: r.source.type }));
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDateRange(value?: string | null): DateRange {
  return (DATE_RANGES as readonly string[]).includes(value || "") ? (value as DateRange) : "Today";
}

function rangeStart(range: DateRange): Date {
  if (range === "Today") return new Date(Date.now() - DAY_MS);
  if (range === "This Week") return new Date(Date.now() - 7 * DAY_MS);
  if (range === "This Month") return new Date(Date.now() - 30 * DAY_MS);
  return new Date(0);
}

/** The user's role id in this workspace: their membership's, else users.role_id when it is their home. */
async function roleInWorkspace(userId: string, workspaceId: string): Promise<string | null> {
  const [membership, user] = await Promise.all([
    prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } }, select: { roleId: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { roleId: true, workspaceId: true } }),
  ]);
  if (membership) return membership.roleId;
  return user?.workspaceId === workspaceId ? user.roleId : null;
}

/** Up to 3 people who joined this workspace since `since`: when their membership began (legacy users: account creation). */
async function recentJoins(workspaceId: string, since: Date) {
  const [memberships, legacy] = await Promise.all([
    prisma.membership.findMany({
      where: { workspaceId, status: "active", createdAt: { gte: since }, user: { status: { not: "deactivated" } } },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: { createdAt: true, user: { select: { id: true, name: true, email: true } } },
    }),
    prisma.user.findMany({
      where: { workspaceId, memberships: { none: {} }, status: { not: "deactivated" }, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: { id: true, name: true, email: true, createdAt: true },
    }),
  ]);
  return [...memberships.map((m) => ({ ...m.user, createdAt: m.createdAt })), ...legacy]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 3);
}

export async function getDashboardData(opts: {
  userId: string;
  userName: string | null;
  workspaceId: string;
  // The user's role permissions (WorkspaceRole.permissions). Decides which panels load.
  permissions: unknown;
  // The user's workspace role id, for sources shared with a role. Looked up when omitted.
  roleId?: string | null;
  dateRange: DateRange;
}) {
  const { userId, userName, workspaceId, permissions, dateRange } = opts;
  // The role in THIS workspace: the membership's, or users.role_id for a legacy home-workspace user.
  const roleId = opts.roleId !== undefined ? opts.roleId : await roleInWorkspace(userId, workspaceId);
  const accessUser = { id: userId, workspaceId, roleId, workspaceRole: { permissions } };
  // Document counts, source names and questions only come from what this user may read.
  const visible = await getVisibleSourceIds(accessUser);
  const chatScope = chatReadWhere(accessUser);
  const gteDate = rangeStart(dateRange);
  const weekAgo = new Date(Date.now() - 7 * DAY_MS);
  const monthAgo = new Date(Date.now() - 30 * DAY_MS);

  const can = {
    readSources: hasPermission(permissions, Permissions.SOURCES_READ),
    manageSources: hasPermission(permissions, Permissions.SOURCES_WRITE),
    readInsights: hasPermission(permissions, Permissions.INSIGHTS_READ),
    manageProjects: hasPermission(permissions, Permissions.PROJECTS_MANAGE),
    invite: hasPermission(permissions, Permissions.TEAMS_MANAGE),
  };

  const [
    totalDocuments,
    docsInRange,
    chatsInRange,
    questionsInRange,
    totalQuestions,
    usersCount,
    projectsCount,
    memoriesCount,
    sources,
    notifications,
    docsBySource,
    newMembers,
    recentQuestionRows,
    allDocsBySource,
  ] = await Promise.all([
    prisma.document.count({ where: { workspaceId, sourceId: { in: visible } } }),
    prisma.document.count({ where: { workspaceId, sourceId: { in: visible }, indexedAt: { gte: gteDate } } }),
    prisma.chatSession.count({ where: { AND: [chatScope, { createdAt: { gte: gteDate } }] } }),
    prisma.chatMessage.count({ where: { session: chatScope, sender: "user", createdAt: { gte: gteDate } } }),
    prisma.chatMessage.count({ where: { session: chatScope, sender: "user" } }),
    prisma.user.count({ where: activeMemberWhere(workspaceId) }),
    prisma.project.count({ where: { workspaceId } }),
    // Memories this user can see: workspace-wide ones plus those from sources they can read.
    prisma.orgMemory.count({
      where: { workspaceId, OR: [{ sourceDocumentId: null }, { sourceDocument: { sourceId: { in: visible } } }] },
    }),
    prisma.source.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, type: true, status: true, lastSyncedAt: true, itemsIndexed: true, userId: true, config: true },
    }),
    // Only workspace-wide notices and the ones meant for this user.
    prisma.notification.findMany({
      where: { workspaceId, OR: [{ userId: null }, { userId }] },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, title: true, message: true, iconType: true, link: true, createdAt: true },
    }),
    prisma.document.groupBy({
      by: ["sourceId"],
      where: { workspaceId, sourceId: { in: visible }, indexedAt: { gte: weekAgo } },
      _count: { _all: true },
      _max: { indexedAt: true },
    }),
    recentJoins(workspaceId, monthAgo),
    // Only conversations this user may open: their own and ones shared with the workspace.
    prisma.chatMessage.findMany({
      where: { session: chatScope, sender: "user" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, text: true, createdAt: true, sessionId: true, session: { select: { title: true } } },
    }),
    // Documents per visible source, for the plan usage meter on Source health.
    prisma.document.groupBy({ by: ["sourceId"], where: { workspaceId, sourceId: { in: visible } }, _count: { _all: true } }),
  ]);

  // Home lists the sources this user may read, plus the ones they administer.
  const visibleSet = new Set(visible);
  const reader = { id: userId, roleId, permissions };
  const shownSources = sources.filter((s) => visibleSet.has(s.id) || canManageSource(reader, s));

  // Connectors write lowercase ("error"), so compare without case.
  const errorSources = shownSources.filter((s) => (s.status || "").toLowerCase() === "error").length;
  const hasFinishedSync = sources.some((s) => s.lastSyncedAt) || totalDocuments > 0;
  const contentQuestions = totalDocuments > 0 ? questionsFromDocuments(await recentReadableDocuments(accessUser)) : [];

  // ── Activity feed: real events only ──
  const sourceById = new Map(shownSources.map((s) => [s.id, s]));
  const activity: ActivityItem[] = [];

  for (const n of notifications) {
    activity.push({
      id: `notif-${n.id}`,
      title: sanitizeNotificationText(n.title),
      desc: sanitizeNotificationText(n.message),
      time: n.createdAt.toISOString(),
      iconType: n.iconType,
      href: notificationHref(n.link, n.iconType),
    });
  }

  for (const g of docsBySource) {
    const src = sourceById.get(g.sourceId);
    const latest = g._max.indexedAt;
    if (!src || !latest) continue;
    const count = g._count._all;
    activity.push({
      id: `docs-${g.sourceId}`,
      title: `${src.name} indexed`,
      desc: `${count} document${count === 1 ? "" : "s"} indexed in the last 7 days`,
      time: latest.toISOString(),
      source: src.type,
      href: "/dashboard/sources",
    });
  }

  for (const m of newMembers) {
    activity.push({
      id: `member-${m.id}`,
      title: `${m.name || m.email} joined`,
      desc: "Joined this workspace",
      time: m.createdAt.toISOString(),
      iconType: "UserPlus",
      href: "/dashboard/teams",
    });
  }

  activity.sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());

  // ── Getting started: every flag from real rows ──
  const onboarding: OnboardingStep[] = [
    {
      id: "connect",
      title: "Connect your first source",
      desc: "Notion, Google Drive, Gmail, GitHub, Slack or Linear.",
      done: sources.length > 0,
      href: "/dashboard/sources",
      allowed: can.manageSources,
    },
    {
      id: "sync",
      title: "Finish a first sync",
      desc: "Corely starts indexing as soon as a source is connected. Watch it here.",
      done: hasFinishedSync,
      href: "/dashboard/sources",
      allowed: can.manageSources,
    },
    {
      id: "ask",
      title: "Ask your first question",
      desc: "Corely answers from your synced documents and cites them.",
      done: totalQuestions > 0,
      href: "/dashboard/ask-corely",
      allowed: true,
    },
    {
      id: "invite",
      title: "Invite a teammate",
      desc: "Let others ask questions across the same sources.",
      done: usersCount > 1,
      href: "/dashboard/teams?invite=1",
      allowed: can.invite,
    },
    {
      id: "project",
      title: "Create a project",
      desc: "Group the documents and memory for one piece of work.",
      done: projectsCount > 0,
      href: "/dashboard/projects",
      allowed: can.manageProjects,
    },
  ];

  const recentQuestions: RecentQuestion[] = recentQuestionRows.map((m) => ({
    id: m.id,
    text: m.text.length > 160 ? `${m.text.slice(0, 157)}...` : m.text,
    chatTitle: m.session.title,
    sessionId: m.sessionId,
    createdAt: m.createdAt.toISOString(),
  }));

  const docCountBySource = new Map(allDocsBySource.map((g) => [g.sourceId, g._count._all]));
  const homeSources: HomeSource[] | null = can.readSources
    ? shownSources.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        status: (s.status || "idle").toLowerCase(),
        lastSyncedAt: s.lastSyncedAt ? s.lastSyncedAt.toISOString() : null,
        itemsIndexed: s.itemsIndexed,
        documents: docCountBySource.get(s.id) ?? 0,
      }))
    : null;

  // Signals need insights:read, the same permission GET /api/insights checks.
  const allInsights = can.readInsights ? await generateDynamicInsights(workspaceId) : null;

  return {
    user: { name: userName || "User" },
    dateRange,
    dateWindow: DATE_RANGE_WINDOW[dateRange],
    stats: {
      documentsIndexed: totalDocuments,
      documentsInRange: docsInRange,
      sourcesConnected: shownSources.length,
      sourcesWithErrors: errorSources,
      // Questions = messages people sent to Corely. Chats = chat sessions started.
      questionsInRange,
      chatsInRange,
      memories: memoriesCount,
    },
    onboarding,
    suggestedQuestions: suggestedQuestions(
      shownSources.filter((s) => visibleSet.has(s.id)).map((s) => s.type),
      contentQuestions
    ),
    /** True when the suggestions start with questions written from the user's own documents. */
    suggestionsFromContent: contentQuestions.length > 0,
    sources: homeSources,
    recentQuestions,
    insights: allInsights ? allInsights.slice(0, 4) : null,
    insightsTotal: allInsights ? allInsights.length : 0,
    activity: activity.slice(0, 6),
  };
}

export type DashboardData = Awaited<ReturnType<typeof getDashboardData>>;

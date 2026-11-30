import { prisma } from "@/lib/db";
import { listWorkspaceMembers } from "@/lib/memberships";
import { subDays, subHours, formatDistanceToNow } from "date-fns";

// "Workspace health" signals (the content insights live in lib/insights/).
// Workspace signals: plain rule-based health checks run on real rows each time
// they are requested. There is no model, no scoring and no history here. Each
// rule looks at sources, documents, chats or members and, when it matches,
// returns one signal with a link to the page where the user can act on it.

export type InsightCategory = "Sources" | "Knowledge" | "Usage" | "People" | "Setup";
export type InsightPriority = "Critical" | "High" | "Medium" | "Low";

export const INSIGHT_CATEGORIES: InsightCategory[] = ["Sources", "Knowledge", "Usage", "People", "Setup"];
export const INSIGHT_PRIORITIES: InsightPriority[] = ["Critical", "High", "Medium", "Low"];

export interface Insight {
  // Stable per rule (and per source when the rule is about one source).
  id: string;
  // Lucide icon name for the row.
  iconType: string;
  title: string;
  description: string;
  category: InsightCategory;
  // Fixed per rule. Says how soon it is worth acting on, not a measured score.
  priority: InsightPriority;
  // What the signal is about: a connected source's name, or "Workspace".
  source: string;
  // Connector type ("notion", "github"…) when the signal is about one source, for its logo.
  sourceType: string | null;
  // Time of the real event behind the signal. Null when there is no single event.
  createdAt: string | null;
  // Page where the user can act on the signal, and the words for that link.
  href: string;
  actionLabel: string;
}

const CONNECTOR_NAMES: Record<string, string> = {
  github: "GitHub",
  slack: "Slack",
  notion: "Notion",
  google_drive: "Google Drive",
  gmail: "Gmail",
  linear: "Linear",
};

const PRIORITY_RANK: Record<InsightPriority, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

// Newest date in a list, or null when the list has no dates.
function latestDate(dates: (Date | null | undefined)[]): Date | null {
  return dates.reduce<Date | null>((latest, d) => (d && (!latest || d > latest) ? d : latest), null);
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function signal(fields: Omit<Insight, "createdAt" | "sourceType" | "source"> & {
  source?: string;
  sourceType?: string | null;
  occurredAt?: Date | null;
}): Insight {
  const { occurredAt, ...rest } = fields;
  return {
    ...rest,
    source: fields.source ?? "Workspace",
    sourceType: fields.sourceType ?? null,
    createdAt: occurredAt ? occurredAt.toISOString() : null,
  };
}

function askSessionHref(sessionId?: string | null) {
  return sessionId ? `/dashboard/ask-corely?session=${encodeURIComponent(sessionId)}` : "/dashboard/ask-corely";
}

export async function generateDynamicInsights(workspaceId: string): Promise<Insight[]> {
  const insights: Insight[] = [];

  const now = new Date();
  const dayAgo = subHours(now, 24);
  const weekAgo = subDays(now, 7);
  const monthAgo = subDays(now, 30);

  // ── 1. Source sync health ────────────────────────────────────────────────
  const sources = await prisma.source.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      type: true,
      status: true,
      errorMessage: true,
      lastSyncedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // Connectors write lowercase statuses, so compare without case.
  const statusOf = (s: { status: string | null }) => (s.status || "").toLowerCase();

  if (sources.length === 0) {
    insights.push(signal({
      id: "setup-no-sources",
      iconType: "Database",
      title: "No sources connected",
      description:
        "Corely answers only from the tools you connect. Connect Notion, Google Drive, Gmail, GitHub, Slack or Linear to get started.",
      category: "Setup",
      priority: "High",
      href: "/dashboard/sources",
      actionLabel: "Connect a source",
    }));
  } else {
    const errorSources = sources.filter((s) => statusOf(s) === "error");
    const syncingSources = sources.filter((s) => statusOf(s) === "syncing");
    const neverSynced = sources.filter(
      (s) => !s.lastSyncedAt && statusOf(s) !== "error" && statusOf(s) !== "syncing"
    );
    const staleSources = sources.filter(
      (s) => s.lastSyncedAt && s.lastSyncedAt < weekAgo && statusOf(s) !== "error" && statusOf(s) !== "syncing"
    );
    const freshSources = sources.filter(
      (s) => s.lastSyncedAt && s.lastSyncedAt >= weekAgo && statusOf(s) !== "error"
    );

    for (const s of errorSources) {
      insights.push(signal({
        id: `source-error-${s.id}`,
        iconType: "AlertTriangle",
        title: `${s.name} sync failed`,
        description: `${s.errorMessage ? `Last error: ${s.errorMessage}. ` : ""}Reconnect the source or run Sync now from Sources. Answers will miss anything new in ${s.name} until it syncs.`,
        category: "Sources",
        priority: "Critical",
        source: s.name,
        sourceType: s.type,
        // updatedAt moves when the status flips to "error".
        occurredAt: s.updatedAt,
        href: "/dashboard/sources",
        actionLabel: "Fix in Sources",
      }));
    }

    for (const s of neverSynced) {
      insights.push(signal({
        id: `source-never-synced-${s.id}`,
        iconType: "RefreshCw",
        title: `${s.name} has never synced`,
        description: "It is connected, but nothing from it is indexed yet. Open Sources and press Sync now.",
        category: "Sources",
        priority: "Medium",
        source: s.name,
        sourceType: s.type,
        occurredAt: s.createdAt,
        href: "/dashboard/sources",
        actionLabel: "Sync in Sources",
      }));
    }

    for (const s of staleSources) {
      insights.push(signal({
        id: `source-stale-${s.id}`,
        iconType: "Clock",
        title: `${s.name} last synced ${formatDistanceToNow(s.lastSyncedAt!, { addSuffix: true })}`,
        description: `Syncs run only when someone starts them. Answers can miss anything added to ${s.name} since then. Press Sync now to catch up.`,
        category: "Sources",
        priority: "Medium",
        source: s.name,
        sourceType: s.type,
        occurredAt: s.lastSyncedAt,
        href: "/dashboard/sources",
        actionLabel: "Sync in Sources",
      }));
    }

    if (syncingSources.length > 0) {
      insights.push(signal({
        id: "sources-syncing",
        iconType: "RefreshCw",
        title: `${plural(syncingSources.length, "source")} syncing now`,
        description: `${syncingSources.map((s) => s.name).join(", ")} ${syncingSources.length > 1 ? "are" : "is"} pulling in documents. New content becomes searchable as it is indexed.`,
        category: "Sources",
        priority: "Low",
        source: syncingSources.length === 1 ? syncingSources[0].name : undefined,
        sourceType: syncingSources.length === 1 ? syncingSources[0].type : null,
        // updatedAt moves when the status flips to "syncing", so it is the closest real start time.
        occurredAt: latestDate(syncingSources.map((s) => s.updatedAt)),
        href: "/dashboard/sources",
        actionLabel: "View in Sources",
      }));
    }

    if (errorSources.length === 0 && staleSources.length === 0 && neverSynced.length === 0 && freshSources.length > 0) {
      insights.push(signal({
        id: "sources-healthy",
        iconType: "CheckCircle2",
        title: `All ${plural(freshSources.length, "source")} healthy`,
        description: `${freshSources.map((s) => s.name).join(", ")} synced in the last 7 days with no errors.`,
        category: "Sources",
        priority: "Low",
        occurredAt: latestDate(freshSources.map((s) => s.lastSyncedAt)),
        href: "/dashboard/sources",
        actionLabel: "View in Sources",
      }));
    }
  }

  // ── 2. Knowledge base growth and freshness ──────────────────────────────
  const [newDocsDay, newDocsWeek, totalDocs, lastIndexed] = await Promise.all([
    prisma.document.count({ where: { workspaceId, indexedAt: { gte: dayAgo } } }),
    prisma.document.count({ where: { workspaceId, indexedAt: { gte: weekAgo } } }),
    prisma.document.count({ where: { workspaceId } }),
    prisma.document.aggregate({ where: { workspaceId }, _max: { indexedAt: true } }),
  ]);
  const lastIndexedAt = lastIndexed._max.indexedAt;

  if (newDocsDay > 0) {
    insights.push(signal({
      id: "docs-indexed-day",
      iconType: "FileText",
      title: `${plural(newDocsDay, "document")} indexed in the last 24 hours`,
      description: `Your connected sources now hold ${plural(totalDocs, "indexed document")} that Corely can search.`,
      category: "Knowledge",
      priority: "Low",
      occurredAt: lastIndexedAt,
      href: "/dashboard/sources",
      actionLabel: "View in Sources",
    }));
  }

  if (newDocsWeek > newDocsDay && newDocsWeek > 5) {
    insights.push(signal({
      id: "docs-indexed-week",
      iconType: "TrendingUp",
      title: `${plural(newDocsWeek, "document")} indexed this week`,
      description: `About ${Math.max(1, Math.round(newDocsWeek / 7))} a day over the last 7 days.`,
      category: "Knowledge",
      priority: "Low",
      occurredAt: lastIndexedAt,
      href: "/dashboard/sources",
      actionLabel: "View in Sources",
    }));
  } else if (newDocsWeek === 0 && sources.length > 0 && totalDocs > 0) {
    insights.push(signal({
      id: "docs-none-week",
      iconType: "Activity",
      title: "No new documents this week",
      description: `Nothing has been indexed in the last 7 days. Your ${plural(totalDocs, "document")} may be out of date. Run Sync now on your sources.`,
      category: "Knowledge",
      priority: "Medium",
      occurredAt: lastIndexedAt,
      href: "/dashboard/sources",
      actionLabel: "Sync in Sources",
    }));
  }

  if (totalDocs > 0) {
    const notRefreshed = await prisma.document.count({ where: { workspaceId, updatedAt: { lt: monthAgo } } });
    const pct = Math.round((notRefreshed / totalDocs) * 100);
    if (pct >= 40) {
      insights.push(signal({
        id: "docs-not-refreshed",
        iconType: "Clock",
        title: `${pct}% of documents not refreshed in 30+ days`,
        description: `${notRefreshed} of ${totalDocs} indexed documents haven't been re-synced in over 30 days. Sync your sources so answers use current versions.`,
        category: "Knowledge",
        priority: pct >= 70 ? "High" : "Medium",
        href: "/dashboard/sources",
        actionLabel: "Sync in Sources",
      }));
    }
  }

  // ── 3. Questions and answers ────────────────────────────────────────────
  const userMessagesWeek = { session: { workspaceId }, sender: "user", createdAt: { gte: weekAgo } };
  const noMatchWeek = {
    session: { workspaceId },
    sender: "corely",
    // The Ask route saves an empty source list when no document matched the question.
    sources: { equals: [] },
    createdAt: { gte: weekAgo },
  };
  const negativeWeek = { session: { workspaceId }, sender: "corely", feedback: "negative", createdAt: { gte: weekAgo } };

  const [questionsWeek, latestQuestion, totalQuestions, chatsWeek, noMatchCount, latestNoMatch, negativeCount, latestNegative] =
    await Promise.all([
      prisma.chatMessage.count({ where: userMessagesWeek }),
      prisma.chatMessage.findFirst({ where: userMessagesWeek, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
      prisma.chatMessage.count({ where: { session: { workspaceId }, sender: "user" } }),
      prisma.chatSession.count({ where: { workspaceId, createdAt: { gte: weekAgo } } }),
      prisma.chatMessage.count({ where: noMatchWeek }),
      prisma.chatMessage.findFirst({ where: noMatchWeek, orderBy: { createdAt: "desc" }, select: { createdAt: true, sessionId: true } }),
      prisma.chatMessage.count({ where: negativeWeek }),
      prisma.chatMessage.findFirst({ where: negativeWeek, orderBy: { createdAt: "desc" }, select: { createdAt: true, sessionId: true } }),
    ]);

  if (noMatchCount > 0) {
    insights.push(signal({
      id: "questions-no-match",
      iconType: "SearchX",
      title: `${plural(noMatchCount, "question")} found no matching documents this week`,
      description:
        "Corely couldn't find anything in your connected sources to answer these. Connect or sync the tool that holds this knowledge, then ask again.",
      category: "Usage",
      priority: noMatchCount >= 3 ? "High" : "Medium",
      occurredAt: latestNoMatch?.createdAt,
      href: askSessionHref(latestNoMatch?.sessionId),
      actionLabel: "Open the latest one",
    }));
  }

  if (negativeCount > 0) {
    insights.push(signal({
      id: "answers-unhelpful",
      iconType: "ThumbsDown",
      title: `${plural(negativeCount, "answer")} marked unhelpful this week`,
      description:
        "People gave these answers a thumbs down. Open the latest one to see the question and the sources it used.",
      category: "Usage",
      priority: negativeCount >= 3 ? "High" : "Medium",
      occurredAt: latestNegative?.createdAt,
      href: askSessionHref(latestNegative?.sessionId),
      actionLabel: "Open the latest one",
    }));
  }

  if (questionsWeek > 0) {
    insights.push(signal({
      id: "questions-week",
      iconType: "MessageSquare",
      title: `${plural(questionsWeek, "question")} asked this week`,
      description: `Across ${plural(chatsWeek, "new chat")} in the last 7 days. ${plural(totalQuestions, "question")} asked in total.`,
      category: "Usage",
      priority: "Low",
      occurredAt: latestQuestion?.createdAt,
      href: "/dashboard/ask-corely",
      actionLabel: "Open Ask Corely",
    }));
  } else if (totalQuestions === 0 && sources.length > 0) {
    insights.push(signal({
      id: "questions-none",
      iconType: "MessageSquare",
      title: "No questions asked yet",
      description: "Ask about a project, a decision or a document. Corely answers from your connected sources and cites them.",
      category: "Usage",
      priority: "Medium",
      href: "/dashboard/ask-corely",
      actionLabel: "Ask a question",
    }));
  }

  // ── 4. Members and teams ────────────────────────────────────────────────
  const [teamsCount, usersCount] = await Promise.all([
    prisma.team.count({ where: { workspaceId } }),
    // Members come from memberships (ENT-31), not users.workspace_id, which is only a home workspace.
    listWorkspaceMembers(workspaceId).then((members) => members.filter((m) => m.status === "active").length),
  ]);

  if (usersCount === 1) {
    insights.push(signal({
      id: "people-solo",
      iconType: "UserPlus",
      title: "You're the only member",
      description: "Invite teammates so they can ask questions across the same connected sources.",
      category: "People",
      priority: "Medium",
      href: "/dashboard/teams?invite=1",
      actionLabel: "Invite teammates",
    }));
  } else if (teamsCount === 0 && usersCount > 1) {
    insights.push(signal({
      id: "people-no-teams",
      iconType: "Users",
      title: "No teams yet",
      description: `This workspace has ${usersCount} members but no teams. Create teams to group people by function.`,
      category: "People",
      priority: "Low",
      href: "/dashboard/teams",
      actionLabel: "Create a team",
    }));
  }

  // ── 5. Connector coverage ───────────────────────────────────────────────
  if (sources.length > 0) {
    const connected = new Set(sources.map((s) => s.type));
    const missing = ["github", "slack", "notion", "google_drive"].filter((t) => !connected.has(t));
    if (missing.length >= 3) {
      insights.push(signal({
        id: "setup-coverage",
        iconType: "Plug",
        title: `${missing.length} common tools not connected`,
        description: `Not connected yet: ${missing.map((t) => CONNECTOR_NAMES[t] || t).join(", ")}. Corely can only answer from the tools you connect.`,
        category: "Setup",
        priority: "Low",
        href: "/dashboard/sources",
        actionLabel: "Connect in Sources",
      }));
    }
  }

  // Most urgent first, then newest event first.
  return insights.sort((a, b) => {
    const byPriority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (byPriority !== 0) return byPriority;
    return (b.createdAt ? Date.parse(b.createdAt) : 0) - (a.createdAt ? Date.parse(a.createdAt) : 0);
  });
}

import { NextRequest } from "next/server";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { canSeeSpend, getUsageSummary, startOfMonthUtc } from "@/lib/usage";
import { activeMemberWhere } from "@/app/api/workspace/members/helpers";

export const dynamic = "force-dynamic";

const DEFAULT_DAYS = 30;

/**
 * GET /api/analytics?days=30
 *
 * - queries / questions: questions asked (user chat messages) in the period;
 * - activeUsers: people who asked, used an AI feature, or signed in to this workspace during the period;
 * - totalUsers: active members of this workspace (memberships, not users.workspace_id);
 * - storage: summed in SQL (octet_length), never by loading documents;
 * - answer quality: share of rated answers marked helpful;
 * - cost: this month's LLM spend (admins / billing / settings managers only).
 */
export async function GET(request: NextRequest) {
  try {
    const { user, workspace } = await auth();
    const workspaceId = workspace.id;

    const rawDays = Number.parseInt(request.nextUrl.searchParams.get("days") ?? "", 10);
    const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(rawDays, 365) : DEFAULT_DAYS;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [questions, answers, feedback, totalUsers, sourcesConnected, documentsIndexed, active, storage] = await Promise.all([
      prisma.chatMessage.count({ where: { sender: "user", createdAt: { gte: since }, session: { workspaceId } } }),
      prisma.chatMessage.count({ where: { sender: "corely", createdAt: { gte: since }, session: { workspaceId } } }),
      prisma.chatMessage.groupBy({
        by: ["feedback"],
        where: { sender: "corely", createdAt: { gte: since }, feedback: { not: null }, session: { workspaceId } },
        _count: { _all: true },
      }),
      prisma.user.count({ where: activeMemberWhere(workspaceId) }),
      prisma.source.count({ where: { workspaceId } }),
      prisma.document.count({ where: { workspaceId } }),
      prisma.$queryRaw<{ count: number }[]>`
        SELECT count(DISTINCT uid)::int AS count FROM (
          SELECT user_id AS uid FROM llm_usage
            WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${since} AND user_id IS NOT NULL
          UNION
          SELECT cs.user_id FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id
            WHERE cs.workspace_id = ${workspaceId}::uuid AND cm.created_at >= ${since} AND cm.sender = 'user' AND cs.user_id IS NOT NULL
          UNION
          SELECT user_id FROM sessions
            WHERE workspace_id = ${workspaceId}::uuid AND COALESCE(last_seen_at, created_at) >= ${since}
        ) a`,
      prisma.$queryRaw<{ bytes: bigint | number | null }[]>`
        SELECT COALESCE(SUM(octet_length(raw_content)), 0)::bigint AS bytes
        FROM documents WHERE workspace_id = ${workspaceId}::uuid`,
    ]);

    const positive = feedback.find((f) => f.feedback === "positive")?._count._all ?? 0;
    const negative = feedback.find((f) => f.feedback === "negative")?._count._all ?? 0;
    const rated = positive + negative;
    const totalBytes = Number(storage[0]?.bytes ?? 0);

    const data = {
      periodDays: days,
      since: since.toISOString(),
      /** Kept for older clients: now the number of questions, not chat sessions. */
      queries: questions,
      questions,
      answers,
      activeUsers: active[0]?.count ?? 0,
      totalUsers,
      sourcesConnected,
      documentsIndexed,
      storageUsedMb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
      feedback: {
        positive,
        negative,
        /** Share of rated answers marked helpful (null with no ratings). */
        helpfulRate: rated > 0 ? Math.round((positive / rated) * 1000) / 1000 : null,
      },
    };

    if (!canSeeSpend(user)) return successResponse(data);

    const monthStart = startOfMonthUtc();
    const [month, period] = await Promise.all([getUsageSummary(workspaceId, monthStart), getUsageSummary(workspaceId, since)]);
    return successResponse({
      ...data,
      llm: {
        costThisMonthUsd: month.costUsd,
        costInPeriodUsd: period.costUsd,
        callsInPeriod: period.calls,
        inputTokensInPeriod: period.inputTokens,
        outputTokensInPeriod: period.outputTokens,
        byFeature: period.byFeature,
        costPerQuestionUsd: questions > 0 ? Math.round((period.costUsd / questions) * 10_000) / 10_000 : null,
      },
    });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("GET /api/analytics error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

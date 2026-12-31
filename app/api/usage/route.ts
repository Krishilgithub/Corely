import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { canSeeSpend, checkBudget, getSpendBreakdown, getUsageSummary, startOfMonthUtc } from "@/lib/usage";

export const dynamic = "force-dynamic";

/** LLM usage features that are an answer to the caller's question. */
const ANSWER_FEATURES = ["ask", "bot"] as const;

/**
 * GET /api/usage: this month's usage for the workspace (calendar month, UTC).
 *
 * Everyone gets the counts the sidebar shows. Admins and people with
 * billing:manage or settings:manage also get LLM spend, tokens and the budget.
 */
export async function GET() {
  try {
    const { user, workspace } = await auth();
    const workspaceId = workspace.id;
    const monthStart = startOfMonthUtc();

    const [docsIndexed, chatsThisMonth, questionsThisMonth, myQuestionsThisMonth] = await Promise.all([
      prisma.document.count({ where: { workspaceId } }),
      prisma.chatSession.count({ where: { workspaceId, createdAt: { gte: monthStart } } }),
      prisma.chatMessage.count({ where: { sender: "user", createdAt: { gte: monthStart }, session: { workspaceId } } }),
      // Answers in the app / API ("ask") and in Slack or Teams ("bot") both count.
      prisma.llmUsage.count({ where: { workspaceId, userId: user.id, feature: { in: [...ANSWER_FEATURES] }, createdAt: { gte: monthStart } } }),
    ]);

    const base = {
      plan: workspace.plan,
      docsIndexed,
      /** Conversations started this month. */
      chatsThisMonth,
      /** Questions asked this month (user messages), across the workspace. */
      questionsThisMonth,
      /** Answers generated for the caller this month (Ask Noviant, the API and the Slack/Teams bots). */
      myAnswersThisMonth: myQuestionsThisMonth,
      periodStart: monthStart.toISOString(),
    };

    if (!canSeeSpend(user)) return successResponse(base);

    const [summary, budget, breakdown] = await Promise.all([
      getUsageSummary(workspaceId, monthStart),
      checkBudget(workspaceId, workspace.settings),
      getSpendBreakdown(workspaceId, monthStart),
    ]);
    return successResponse({
      ...base,
      llm: {
        costUsd: summary.costUsd,
        inputTokens: summary.inputTokens,
        outputTokens: summary.outputTokens,
        calls: summary.calls,
        byFeature: summary.byFeature,
        byModel: summary.byModel,
        /** Null means no budget is set (unlimited). */
        budgetUsd: budget.budgetUsd,
        remainingUsd: budget.remainingUsd,
        budgetReached: !budget.allowed,
        /** Spend per UTC day this month (Settings → Budgets chart). */
        daily: breakdown.daily,
        /** Top ten spenders this month. */
        byPerson: breakdown.byPerson,
      },
    });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("GET /api/usage error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

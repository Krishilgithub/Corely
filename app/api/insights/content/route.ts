import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse } from "@/lib/api-response";
import { getDocumentAccessContext } from "@/lib/document-access";
import { INSIGHT_KINDS, listInsightsFor } from "@/lib/insights/store";
import { hasAnthropicKey } from "@/lib/anthropic";
import { insightRouteError } from "../_errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/insights/content?status=open|resolved|all&kind=blocker&dismissed=1&limit=50
 *
 * Content insights (AI-05) generated from content everyone in the workspace can see, with evidence
 * re-checked against the caller's access. Dismissed ones are hidden unless dismissed=1.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.INSIGHTS_READ);
    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status");
    const status = statusParam === "resolved" || statusParam === "all" ? statusParam : "open";
    const kindParam = url.searchParams.get("kind");
    const kind = kindParam && (INSIGHT_KINDS as readonly string[]).includes(kindParam) ? kindParam : null;
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 100)));

    const ctx = await getDocumentAccessContext(user);
    const [insights, lastRun] = await Promise.all([
      listInsightsFor(ctx, { status, kind, includeDismissed: url.searchParams.get("dismissed") === "1", limit }),
      prisma.job.findFirst({
        where: { type: "insights.generate", workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: { status: true, runAt: true, finishedAt: true, lastError: true },
      }),
    ]);
    const projectIds = [...new Set(insights.map((i) => i.projectId).filter((x): x is string => !!x))];
    const projects = projectIds.length
      ? await prisma.project.findMany({ where: { id: { in: projectIds }, workspaceId: user.workspaceId }, select: { id: true, name: true } })
      : [];
    const names = new Map(projects.map((p) => [p.id, p.name]));
    return successResponse({
      insights: insights.map((i) => ({ ...i, project: i.projectId && names.has(i.projectId) ? { id: i.projectId, name: names.get(i.projectId) } : null })),
      generation: {
        configured: hasAnthropicKey(),
        lastRun: lastRun ? { status: lastRun.status, runAt: lastRun.runAt, finishedAt: lastRun.finishedAt, failed: lastRun.status === "failed" || lastRun.status === "dead" } : null,
      },
    });
  } catch (error) {
    return insightRouteError(error, "GET /api/insights/content");
  }
}

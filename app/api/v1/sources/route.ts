import { prisma } from "@/lib/db";
import { authenticateApiKey, apiKeySourceIds, v1HandleError, v1Json } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/sources (scope: sources:read). Connected sources shared with everyone in the
 * workspace. Never private or role-restricted sources, never tokens or settings.
 */
export async function GET(request: Request) {
  try {
    const { workspace } = await authenticateApiKey(request, "sources:read");
    const ids = await apiKeySourceIds(workspace.id);
    const sources = await prisma.source.findMany({
      where: { workspaceId: workspace.id, id: { in: ids } },
      orderBy: { createdAt: "asc" },
      select: { id: true, type: true, name: true, status: true, lastSyncedAt: true, itemsIndexed: true, createdAt: true },
    });
    return v1Json({
      sources: sources.map((s) => ({
        id: s.id,
        type: s.type,
        name: s.name,
        status: s.status,
        documents: s.itemsIndexed,
        lastSyncedAt: s.lastSyncedAt?.toISOString() ?? null,
        createdAt: s.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    return v1HandleError(err, "sources");
  }
}

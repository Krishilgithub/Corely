/**
 * GET /api/sources/[sourceId]/sites[?q=]
 * SharePoint sites a OneDrive & SharePoint source's account can read (the ones it follows first),
 * for choosing which sites Noviant indexes (Source.config.siteIds; saved through POST /config).
 * `q` searches site names on Microsoft's side. Only real sites: when Microsoft can't be reached it
 * answers with an error, never sample data.
 * Response: { sites: [{ id, name, webUrl, followed }], truncated }
 */
import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { graphClientForSource, isForbidden, MicrosoftReconnectError } from "@/modules/sources/connectors/microsoft-graph";
import { listSharePointSites } from "@/modules/sources/connectors/microsoft-onedrive";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ sourceId: string }> }) {
  let user;
  try {
    user = await requirePermission(Permissions.SOURCES_WRITE);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    return errorResponse("Unauthorized", 401);
  }
  const { sourceId } = await params;

  const access = await getSourceForUser(user, sourceId);
  if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
  if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change its sites", 403);
  const source = access.source;
  if (source.type !== "microsoft_onedrive") return errorResponse("Site selection is only supported for OneDrive & SharePoint sources", 400);
  if (!source.refreshToken) return errorResponse("Reconnect OneDrive & SharePoint to load your sites", 409);

  const q = (request.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
  try {
    const client = await graphClientForSource(source);
    return successResponse(await listSharePointSites(client, q));
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) return errorResponse("Reconnect OneDrive & SharePoint to load your sites", 409);
    if (isForbidden(err)) return errorResponse("Microsoft didn't allow listing SharePoint sites for this account (Sites.Read.All). Reconnect, or ask your Microsoft 365 admin.", 502);
    console.error("[Get Sites] Failed to list SharePoint sites:", err instanceof Error ? err.message : "error");
    return errorResponse("Could not load your SharePoint sites. Try again, or reconnect OneDrive & SharePoint.", 502);
  }
}

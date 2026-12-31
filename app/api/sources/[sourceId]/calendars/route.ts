/**
 * GET /api/sources/[sourceId]/calendars
 * The calendars on a Google Calendar source's account (own, shared, subscribed), for choosing which
 * ones Noviant indexes (Source.config.calendarIds; saved through POST /config). Only real calendars:
 * when Google can't be reached it answers with an error, never sample data.
 * Response: { calendars: [{ id, name, primary, accessRole }] } (the primary calendar's id is "primary").
 */
import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { GoogleReconnectError } from "@/modules/sources/connectors/google-auth";
import { listCalendars } from "@/modules/sources/connectors/google-calendar";

export const dynamic = "force-dynamic";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ sourceId: string }> }) {
  let user;
  try {
    // Listing reads the owner's calendar list, and is only used to change the sync scope.
    user = await requirePermission(Permissions.SOURCES_WRITE);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    return errorResponse("Unauthorized", 401);
  }
  const { sourceId } = await params;

  const access = await getSourceForUser(user, sourceId);
  if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
  if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change its calendars", 403);
  const source = access.source;
  if (source.type !== "google_calendar") return errorResponse("Calendar selection is only supported for Google Calendar sources", 400);
  if (!source.refreshToken) return errorResponse("Reconnect Google Calendar to load your calendars", 409);

  try {
    return successResponse({ calendars: await listCalendars(source) });
  } catch (err) {
    if (err instanceof GoogleReconnectError) return errorResponse("Reconnect Google Calendar to load your calendars", 409);
    // The reason only: Google's error objects carry the request and its auth header.
    console.error("[Get Calendars] Failed to list calendars:", err instanceof Error ? err.message : "error");
    return errorResponse("Could not load your calendars from Google. Try again, or reconnect Google Calendar.", 502);
  }
}

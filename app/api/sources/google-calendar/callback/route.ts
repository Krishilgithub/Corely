/**
 * GET /api/sources/google-calendar/callback — Google redirects here after consent. Verifies the single-use
 * state, checks the plan, stores the source with encrypted tokens, records the Google identity
 * and queues the first sync (modules/sources/connectors/google-oauth.ts).
 */
import { NextRequest } from "next/server";
import { completeGoogleConnect } from "@/modules/sources/connectors/google-oauth";
import { GOOGLE_CALENDAR_CONNECTOR } from "@/modules/sources/connectors/google-connectors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return completeGoogleConnect(request, GOOGLE_CALENDAR_CONNECTOR);
}

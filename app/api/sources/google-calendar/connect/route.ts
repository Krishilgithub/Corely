/** GET /api/sources/google-calendar/connect — start the Google OAuth flow (needs sources:write). */
import { startGoogleConnect } from "@/modules/sources/connectors/google-oauth";
import { GOOGLE_CALENDAR_CONNECTOR } from "@/modules/sources/connectors/google-connectors";

export const dynamic = "force-dynamic";

export async function GET() {
  return startGoogleConnect(GOOGLE_CALENDAR_CONNECTOR);
}

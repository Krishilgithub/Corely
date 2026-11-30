/** GET /api/sources/gmail/connect — start the Google OAuth flow (needs sources:write). */
import { startGoogleConnect } from "@/modules/sources/connectors/google-oauth";
import { GMAIL_CONNECTOR } from "@/modules/sources/connectors/google-connectors";

export const dynamic = "force-dynamic";

export async function GET() {
  return startGoogleConnect(GMAIL_CONNECTOR);
}

/**
 * GET /api/sources/microsoft/admin-consent?product=teams[&tenant=<tenant id or domain>] — sends a
 * Microsoft 365 tenant admin to approve every Noviant permission for their organization (needed for
 * Teams channel messages), then continues to the normal connect. Needs sources:write in Noviant;
 * Microsoft checks that the person is a tenant admin.
 */
import { NextRequest } from "next/server";
import { startMicrosoftAdminConsent } from "@/modules/sources/connectors/microsoft-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return startMicrosoftAdminConsent(request);
}

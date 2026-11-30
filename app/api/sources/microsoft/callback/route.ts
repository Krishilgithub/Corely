/**
 * GET /api/sources/microsoft/callback — the ONE redirect URI of the Corely Entra app, for every product
 * and for the admin-consent round trip. See modules/sources/connectors/microsoft-oauth.ts.
 */
import { NextRequest } from "next/server";
import { completeMicrosoftCallback } from "@/modules/sources/connectors/microsoft-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return completeMicrosoftCallback(request);
}

/**
 * GET /api/sources/microsoft/connect?product=outlook|onedrive|teams|calendar — start connecting a
 * Microsoft 365 product (one Entra app for all four). See modules/sources/connectors/microsoft-oauth.ts.
 */
import { NextRequest } from "next/server";
import { startMicrosoftConnect } from "@/modules/sources/connectors/microsoft-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return startMicrosoftConnect(request);
}

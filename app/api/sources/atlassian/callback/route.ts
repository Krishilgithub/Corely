/**
 * GET /api/sources/atlassian/callback — end of the Atlassian OAuth flow for Jira and Confluence
 * (the one callback URL registered on the Atlassian app). Checks the single-use state for this
 * user and workspace (verifyOAuthCallback), then stores a source per site; see
 * modules/sources/connectors/atlassian-connect.ts.
 */
import type { NextRequest } from "next/server";
import { completeAtlassianConnect } from "@/modules/sources/connectors/atlassian-connect";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return completeAtlassianConnect(request);
}

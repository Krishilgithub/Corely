/** GET /api/sources/jira/connect — start the Atlassian OAuth flow for Jira (modules/sources/connectors/atlassian-connect.ts). */
import { startAtlassianConnect } from "@/modules/sources/connectors/atlassian-connect";

export const dynamic = "force-dynamic";

export async function GET() {
  return startAtlassianConnect("jira");
}

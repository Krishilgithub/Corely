import { listResponse, requireScimToken, scimJson } from "@/lib/sso/scim";
import { resourceTypes } from "../discovery";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/ResourceTypes — User and Group. Needs a SCIM token. */
export async function GET(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const list = resourceTypes();
  return scimJson(listResponse(list, list.length, 1));
}

import { listResponse, requireScimToken, scimJson } from "@/lib/sso/scim";
import { schemas } from "../discovery";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/Schemas — the User and Group attributes this server understands. Needs a SCIM token. */
export async function GET(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  const list = schemas();
  return scimJson(listResponse(list, list.length, 1));
}

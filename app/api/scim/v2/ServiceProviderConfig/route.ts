import { requireScimToken, scimJson } from "@/lib/sso/scim";
import { serviceProviderConfig } from "../discovery";

export const dynamic = "force-dynamic";

/** GET /api/scim/v2/ServiceProviderConfig — what this SCIM server supports. Needs a SCIM token. */
export async function GET(request: Request) {
  const auth = await requireScimToken(request);
  if (auth instanceof Response) return auth;
  return scimJson(serviceProviderConfig());
}

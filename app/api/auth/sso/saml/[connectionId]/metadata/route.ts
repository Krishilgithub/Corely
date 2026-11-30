import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { serviceProviderMetadata } from "@/lib/sso/saml";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/sso/saml/:connectionId/metadata
 * Public on purpose: SAML SP metadata (our entity ID and ACS URL) for the IdP admin to import.
 * Contains no secrets. This URL is also the SP entity ID (Audience).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return new NextResponse("Not found", { status: 404 });
  const connection = await prisma.ssoConnection.findUnique({ where: { id: connectionId }, select: { id: true, type: true } });
  if (!connection || connection.type !== "saml") return new NextResponse("Not found", { status: 404 });
  return new NextResponse(serviceProviderMetadata(connection), {
    headers: { "content-type": "application/samlmetadata+xml; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}

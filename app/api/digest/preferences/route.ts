import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { DIGEST_FREQUENCIES, DIGEST_SECTIONS, readDigestPreferences } from "@/lib/digest/prefs";
import { saveDigestPreferences } from "@/lib/digest/send";
import { resolveProvider } from "@/lib/email";

export const dynamic = "force-dynamic";

function emailConfigured(): boolean {
  try {
    return resolveProvider() !== null;
  } catch {
    return false;
  }
}

function present(prefs: ReturnType<typeof readDigestPreferences>, workspaceId: string) {
  return {
    frequency: prefs.frequency,
    sections: prefs.sections,
    lastSentAt: prefs.lastSent[workspaceId] ?? null,
    emailConfigured: emailConfigured(),
  };
}

// GET /api/digest/preferences — your digest settings (they apply to every workspace you belong to).
export async function GET() {
  try {
    const { user } = await auth();
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { preferences: true } });
    return successResponse(present(readDigestPreferences(row?.preferences), user.workspaceId));
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/digest/preferences error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

const schema = z.object({
  frequency: z.enum(DIGEST_FREQUENCIES).optional(),
  sections: z.object(Object.fromEntries(DIGEST_SECTIONS.map((s) => [s, z.boolean().optional()])) as Record<(typeof DIGEST_SECTIONS)[number], z.ZodOptional<z.ZodBoolean>>).partial().optional(),
});

// PUT /api/digest/preferences { frequency?, sections? }
export async function PUT(request: NextRequest) {
  try {
    const { user } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Invalid digest settings", 400);
    const sections = parsed.data.sections
      ? Object.fromEntries(Object.entries(parsed.data.sections).filter(([, v]) => typeof v === "boolean"))
      : undefined;
    const prefs = await saveDigestPreferences(user.id, { frequency: parsed.data.frequency, sections });
    return successResponse(present(prefs, user.workspaceId));
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("PUT /api/digest/preferences error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

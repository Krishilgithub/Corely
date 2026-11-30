import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { FeaturePermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { listMemoriesForAdmin, type AdminMemoryFilters } from "@/lib/memory/admin";
import { MEMORY_STATUSES } from "@/lib/memory/access";
import { adminMemoryError, uuid } from "./shared";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

const querySchema = z.object({
  q: z.string().trim().max(200).optional(),
  sourceId: uuid.optional(),
  documentId: uuid.optional(),
  category: z.string().trim().min(1).max(40).optional(),
  status: z.enum([...MEMORY_STATUSES, "all"]).optional(),
  origin: z.enum(["manual", "extracted"]).optional(),
  author: z.union([uuid, z.literal("corely")]).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  lowConfidence: z.enum(["1", "true"]).optional(),
  edited: z.enum(["1", "true"]).optional(),
});

/**
 * GET /api/admin/memory — "Manage memory": every memory of the workspace an admin may govern
 * (memory:manage), with provenance, filters and counts. Other people's private memories are only
 * counted; memories from documents the admin can't open come back redacted (lib/memory/admin.ts).
 *
 * Query: q, sourceId, documentId, category, status (active|superseded|archived|all, default all),
 * origin (manual|extracted), author (user id | "corely"), from/to (ISO, on createdAt), lowConfidence=1,
 * edited=1, limit (≤100), offset.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const params = new URL(request.url).searchParams;

    const raw: Record<string, string> = {};
    for (const key of Object.keys(querySchema.shape)) {
      const v = params.get(key)?.trim();
      // "all" means no filter, except for status where it is a value.
      if (v && (v !== "all" || key === "status")) raw[key] = v;
    }
    const parsed = querySchema.safeParse(raw);
    if (!parsed.success) return errorResponse(`Invalid filter: ${parsed.error.issues[0]?.path.join(".") || "query"}`, 400);
    const f = parsed.data;

    const limitParam = Number.parseInt(params.get("limit") ?? "", 10);
    const offsetParam = Number.parseInt(params.get("offset") ?? "", 10);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isFinite(offsetParam) ? Math.min(Math.max(offsetParam, 0), 1_000_000) : 0;

    const filters: AdminMemoryFilters = {
      q: f.q || undefined,
      sourceId: f.sourceId,
      documentId: f.documentId,
      category: f.category,
      status: f.status ?? "all",
      origin: f.origin,
      author: f.author,
      from: f.from ? new Date(f.from) : undefined,
      to: f.to ? new Date(f.to) : undefined,
      lowConfidence: !!f.lowConfidence,
      edited: !!f.edited,
    };
    return successResponse(await listMemoriesForAdmin(user, filters, { limit, offset }));
  } catch (error) {
    return adminMemoryError(error, "GET /api/admin/memory");
  }
}

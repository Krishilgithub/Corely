/**
 * GET  /api/documents?sourceId=&q=&limit=100&cursor=<documentId>   (or &offset=<n> for numbered pages)
 *      Document metadata (never rawContent) the caller may read: a readable source and, for
 *      documents restricted in their tool, a matching principal (CON-02). Newest first.
 *      Each document carries `access: { mode, principals }`.
 *      Returns { documents, hasMore, nextCursor }; pass nextCursor back as `cursor`.
 *      With `offset` (and no cursor) it skips that many rows and also returns `total`.
 * POST /api/documents  { sourceId, title, fileType?, rawContent }
 *      Index a hand-written document into a source the caller may manage (sources:write).
 */

import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { documentAclWhere, getDocumentAccessContext } from "@/lib/document-access";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { deleteDocumentById, upsertDocument } from "@/modules/sources/pipeline";
import { documentRouteError, DOCUMENT_LIST_SELECT, refreshSourceCount, withAccessSummary } from "./shared";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const createDocumentSchema = z.object({
  sourceId: z.string().uuid(),
  title: z.string().trim().min(1).max(500),
  fileType: z.string().trim().max(40).optional(),
  rawContent: z.string().min(1).max(2_000_000),
});

const isUuid = (v: string | null): v is string => !!v && z.string().uuid().safeParse(v).success;

export async function GET(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const params = request.nextUrl.searchParams;

    const rawLimit = Number.parseInt(params.get("limit") ?? "", 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    const sourceId = params.get("sourceId");
    const cursor = params.get("cursor");
    const q = params.get("q")?.trim().slice(0, 200) || "";

    if (sourceId && !isUuid(sourceId)) return errorResponse("Source not found", 404);
    // A source the caller can't read looks the same as an empty one: no documents.
    const scope = await getDocumentAccessContext(user, sourceId ? [sourceId] : null);
    if (sourceId && !scope.sourceIds.includes(sourceId)) {
      return successResponse({ documents: [], hasMore: false, nextCursor: null });
    }

    const where: Prisma.DocumentWhereInput = {
      AND: [documentAclWhere(scope), ...(q ? [{ title: { contains: q, mode: "insensitive" as const } }] : [])],
    };

    // A cursor from another workspace or an unreadable source just starts from the top.
    const cursorValid = isUuid(cursor)
      ? !!(await prisma.document.findFirst({ where: { ...where, id: cursor }, select: { id: true } }))
      : false;

    // Numbered pages (the Manage documents dialog): offset instead of a cursor, plus the total.
    const rawOffset = Number.parseInt(params.get("offset") ?? "", 10);
    const offset = !cursorValid && Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
    const wantsTotal = params.has("offset");

    const [rows, total] = await Promise.all([
      prisma.document.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        ...(cursorValid && cursor ? { cursor: { id: cursor }, skip: 1 } : offset ? { skip: offset } : {}),
        select: DOCUMENT_LIST_SELECT,
      }),
      wantsTotal ? prisma.document.count({ where }) : Promise.resolve(undefined),
    ]);

    const hasMore = rows.length > limit;
    const documents = hasMore ? rows.slice(0, limit) : rows;
    return successResponse({
      documents: await withAccessSummary(documents),
      hasMore,
      nextCursor: hasMore ? documents[documents.length - 1].id : null,
      ...(total !== undefined ? { total } : {}),
    });
  } catch (error) {
    return documentRouteError(error, "GET /api/documents");
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);

    const body = await request.json().catch(() => null);
    const result = createDocumentSchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid payload", 400);
    }
    const { sourceId, title, fileType, rawContent } = result.data;

    const access = await getSourceForUser(user, sourceId);
    if (!access || !access.canRead) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source can add documents to it", 403);

    const content = rawContent.replace(/\0/g, "");
    // Plan limits (ENT-26): one more document and its text.
    await assertWithinLimit(user.workspaceId, "documents");
    await assertWithinLimit(user.workspaceId, "storage", Buffer.byteLength(content, "utf8"));
    const upserted = await upsertDocument({
      sourceId,
      externalId: `manual-${crypto.randomUUID()}`,
      title,
      fileType: fileType || "manual_upload",
      content,
      sourceUpdatedAt: new Date(),
      metadata: { addedBy: user.id },
    });

    if (upserted.status === "failed") {
      // Nothing searchable was stored. Remove the half-saved document and say so.
      await deleteDocumentById(upserted.documentId).catch(() => undefined);
      await refreshSourceCount(sourceId);
      return errorResponse("The document could not be indexed. Please try again.", 502);
    }

    await refreshSourceCount(sourceId);
    const row = await prisma.document.findFirst({
      where: { id: upserted.documentId, workspaceId: user.workspaceId },
      select: DOCUMENT_LIST_SELECT,
    });
    const [document] = row ? await withAccessSummary([row]) : [null];
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "document.create",
      targetType: "document",
      targetId: upserted.documentId,
      details: `Added a document to ${access.source.name}`,
      metadata: { sourceId, fileType: fileType || "manual_upload", chars: content.length },
      request,
    });

    return successResponse({ document, status: upserted.status, warning: null }, 201);
  } catch (error) {
    if (error instanceof LimitExceededError) return errorResponse(error.message, 402);
    return documentRouteError(error, "POST /api/documents");
  }
}

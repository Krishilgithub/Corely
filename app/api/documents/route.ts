/**
 * GET  /api/documents?sourceId=&q=&limit=100&cursor=<documentId>
 *      Document metadata (never rawContent) from sources the caller may read. Newest first.
 *      Returns { documents, hasMore, nextCursor }; pass nextCursor back as `cursor`.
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
import { getSourceForUser, getVisibleSourceIds } from "@/lib/source-access";
import { deleteDocumentById, upsertDocument } from "@/modules/sources/pipeline";
import { documentRouteError, DOCUMENT_LIST_SELECT, refreshSourceCount } from "./shared";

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

    const visible = await getVisibleSourceIds(user);
    if (sourceId && !isUuid(sourceId)) return errorResponse("Source not found", 404);
    // A source the caller can't read looks the same as an empty one: no documents.
    const sourceFilter = sourceId ? (visible.includes(sourceId) ? [sourceId] : []) : visible;

    const where: Prisma.DocumentWhereInput = {
      workspaceId: user.workspaceId,
      sourceId: { in: sourceFilter },
      ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
    };

    // A cursor from another workspace or an unreadable source just starts from the top.
    const cursorValid = isUuid(cursor)
      ? !!(await prisma.document.findFirst({ where: { ...where, id: cursor }, select: { id: true } }))
      : false;

    const rows = await prisma.document.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursorValid && cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: DOCUMENT_LIST_SELECT,
    });

    const hasMore = rows.length > limit;
    const documents = hasMore ? rows.slice(0, limit) : rows;
    return successResponse({
      documents,
      hasMore,
      nextCursor: hasMore ? documents[documents.length - 1].id : null,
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
    const document = await prisma.document.findFirst({
      where: { id: upserted.documentId, workspaceId: user.workspaceId },
      select: DOCUMENT_LIST_SELECT,
    });

    return successResponse({ document, status: upserted.status, warning: null }, 201);
  } catch (error) {
    return documentRouteError(error, "POST /api/documents");
  }
}

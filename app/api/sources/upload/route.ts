/**
 * POST /api/sources/upload  (multipart form, field "file")
 * Extracts the text of a PDF, Word or text file and indexes it into the workspace's shared
 * "Manual Uploads" source through the ingestion pipeline. Needs sources:write.
 */
import { NextRequest } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { canManageSource, readerOf } from "@/lib/source-access";
import { deleteDocumentById, upsertDocument } from "@/modules/sources/pipeline";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const formData = await request.formData();
    const file = formData.get("file");

    if (!file || typeof file === "string") {
      return errorResponse("No file provided", 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return errorResponse("Files must be 25 MB or smaller", 413);
    }

    const title = (file.name || "Untitled upload").slice(0, 500);
    const fileType = (file.name.split('.').pop() || "txt").toLowerCase();
    
    let rawContent = "";
    if (fileType === "pdf") {
      // --- Polyfill missing DOM APIs for pdf.js in Node ---
      if (typeof globalThis.DOMMatrix === "undefined") {
        globalThis.DOMMatrix = class DOMMatrix {
          a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
          constructor() {}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any;
      }
      if (typeof globalThis.ImageData === "undefined") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        globalThis.ImageData = class ImageData {} as any;
      }
      if (typeof globalThis.Path2D === "undefined") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        globalThis.Path2D = class Path2D {} as any;
      }
      // ----------------------------------------------------
      const arrayBuffer = await file.arrayBuffer();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pdfImport = require("pdf-parse");
      const PDFParseClass = pdfImport.PDFParse || (typeof pdfImport === "function" ? pdfImport : pdfImport.default);
      
      try {
        PDFParseClass.setWorker(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"));
      } catch (e) {
        console.warn("[Upload] Failed to set local pdf.js worker:", e);
      }
      const parser = new PDFParseClass({ data: Buffer.from(arrayBuffer) });
      const parsed = await parser.getText();
      rawContent = parsed.text;
      await parser.destroy();
    } else if (fileType === "docx" || fileType === "doc") {
      const arrayBuffer = await file.arrayBuffer();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mammoth = require("mammoth");
      const result = await mammoth.extractRawText({ buffer: Buffer.from(arrayBuffer) });
      rawContent = result.value;
    } else {
      rawContent = await file.text();
    }

    const content = rawContent.replace(/\0/g, ""); // Strip null bytes for Postgres
    if (!content.trim()) {
      return errorResponse("No text could be read from this file", 422);
    }

    // Plan limits (ENT-26): one more document and its text must fit the plan.
    await assertWithinLimit(user.workspaceId, "documents");
    await assertWithinLimit(user.workspaceId, "storage", Buffer.byteLength(content, "utf8"));

    // Uploads share one "Manual Uploads" source per workspace, visible to everyone.
    let source = await prisma.source.findFirst({
      where: { workspaceId: user.workspaceId, type: "manual_upload" },
    });
    if (!source) {
      await assertWithinLimit(user.workspaceId, "sources");
      source = await prisma.source.create({
        data: {
          workspaceId: user.workspaceId,
          userId: user.id,
          type: "manual_upload",
          name: "Manual Uploads",
          status: "synced",
          itemsIndexed: 0,
          lastSyncedAt: new Date(),
          config: { permissions: "everyone" },
        },
      });
    }
    if (!canManageSource(readerOf(user), source)) {
      return errorResponse("Forbidden", 403);
    }

    const upserted = await upsertDocument({
      sourceId: source.id,
      externalId: `upload_${crypto.randomUUID()}`,
      title,
      fileType,
      content,
      sourceUpdatedAt: new Date(),
      metadata: { uploadedBy: user.id },
    });

    if (upserted.status === "failed") {
      // Nothing searchable was stored. Remove the half-saved document and say so.
      await deleteDocumentById(upserted.documentId).catch(() => undefined);
      return errorResponse("The file could not be indexed. Please try again.", 502);
    }

    const count = await prisma.document.count({ where: { sourceId: source.id } });
    await prisma.source.update({
      where: { id: source.id },
      data: { itemsIndexed: count, lastSyncedAt: new Date(), status: "synced" },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "document.upload",
      targetType: "document",
      targetId: upserted.documentId,
      details: JSON.stringify({ title, fileType }),
      request,
    });
    return successResponse({
      message: "File uploaded successfully",
      documentId: upserted.documentId,
      status: upserted.status,
      warning: null,
    });
  } catch (err) {
    if (err instanceof LimitExceededError) return errorResponse(err.message, 402);
    if (err instanceof Error && err.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[Manual Upload Error]", err);
    // Parser errors can quote file internals; keep the reply generic.
    return errorResponse("Upload failed. Check the file and try again.", 500);
  }
}

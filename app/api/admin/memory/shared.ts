/** Helpers shared by the admin memory routes (app/api/admin/memory/**). */
import { z } from "zod";
import { errorResponse } from "@/lib/api-response";
import { MemoryAdminError } from "@/lib/memory/admin";

export const uuid = z.string().uuid();

/** Maps thrown errors to responses: auth → 401/403, MemoryAdminError → its status, the rest → 500. */
export function adminMemoryError(error: unknown, label: string) {
  if (error instanceof MemoryAdminError) return errorResponse(error.message, error.status);
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
  console.error(`${label} error:`, error instanceof Error ? error.message : "error");
  return errorResponse("Internal Server Error", 500);
}

/** One of a source or a document: what "Forget everything learned from …" and the extraction switch act on. */
export const targetSchema = z.union([
  z.object({ sourceId: uuid, documentId: z.undefined().optional() }),
  z.object({ documentId: uuid, sourceId: z.undefined().optional() }),
]);

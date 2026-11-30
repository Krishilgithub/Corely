import { errorResponse } from "@/lib/api-response";

export function insightRouteError(error: unknown, label: string) {
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}

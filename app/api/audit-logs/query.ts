import type { Prisma } from "@prisma/client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A yyyy-mm-dd (start of day UTC) or full ISO timestamp, or null. `endOfDay` makes a date inclusive. */
function parseDate(value: string | null, endOfDay = false): Date | null {
  if (!value) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(d.getTime())) return null;
  if (dateOnly && endOfDay) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

export interface AuditFilters {
  action?: string;
  userId?: string;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
}

/** Filters from ?action=&userId=&from=&to= (dates inclusive, yyyy-mm-dd or ISO). Invalid values are ignored. */
export function auditFiltersFrom(params: URLSearchParams): AuditFilters {
  const action = params.get("action")?.trim().slice(0, 100) || undefined;
  const userIdRaw = params.get("userId") || params.get("actor") || "";
  const userId = UUID_RE.test(userIdRaw) ? userIdRaw : undefined;
  const from = parseDate(params.get("from")) ?? undefined;
  const to = parseDate(params.get("to"), true) ?? undefined;
  return { action, userId, from, to };
}

export function auditWhere(workspaceId: string, f: AuditFilters): Prisma.AuditLogWhereInput {
  return {
    workspaceId,
    ...(f.action ? { action: f.action } : {}),
    ...(f.userId ? { userId: f.userId } : {}),
    ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } } : {}),
  };
}

/**
 * Audit trail (ENT-10). Every security- or data-relevant action calls `logAudit`. Wave 2 agent B6
 * upgrades the implementation (hash chain, retention, export) without changing this signature;
 * other areas call it now.
 *
 *   await logAudit({ workspaceId, userId, action: "source.delete", targetType: "source", targetId: id,
 *                    details: `Deleted ${name}`, request });
 *
 * Action names are "<area>.<verb>" in lower case (auth.login, auth.login_failed, member.role_change,
 * source.connect, document.delete, apikey.create, sso.update, export.create, workspace.delete_request…).
 * Never put secrets, tokens or message/document content in details or metadata.
 */
import { prisma } from "./db";

export interface AuditEvent {
  workspaceId: string;
  /** Acting user; null for system jobs, SCIM or API-key calls without a user. */
  userId?: string | null;
  action: string;
  details: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  /** When given, IP and user agent are recorded from it. */
  request?: Request | null;
}

function clientIp(request: Request | null | undefined): string | null {
  if (!request) return null;
  const fwd = request.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0] : request.headers.get("x-real-ip"))?.trim() || null;
}

/** Record an audit event. Never throws: auditing must not break the action being audited. */
export async function logAudit(event: AuditEvent): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        workspaceId: event.workspaceId,
        userId: event.userId ?? null,
        action: event.action,
        details: event.details.slice(0, 1000),
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        metadata: (event.metadata ?? {}) as object,
        ipAddress: clientIp(event.request),
        userAgent: event.request?.headers.get("user-agent")?.slice(0, 300) ?? null,
      },
    });
  } catch (err) {
    console.error("[audit] failed to record", event.action, err instanceof Error ? err.message : err);
  }
}

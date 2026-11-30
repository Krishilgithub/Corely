/**
 * Audit trail (ENT-10). Every security- or data-relevant action calls `logAudit`.
 *
 *   await logAudit({ workspaceId, userId, action: "source.delete", targetType: "source", targetId: id,
 *                    details: `Deleted ${name}`, request });
 *
 * Action names are "<area>.<verb>" in lower case (auth.login, auth.login_failed, member.role_change,
 * source.connect, document.delete, apikey.create, sso.update, export.create, workspace.delete_request…).
 * Never put secrets, tokens or message/document content in details or metadata.
 *
 * Tamper evidence: rows form a hash chain per workspace. Each row stores
 *   hash = sha256(prevHash + canonicalJson(row))
 * where prevHash is the previous row's hash (or the retention anchor, see below). Writers take a
 * per-workspace advisory lock so concurrent requests cannot fork the chain, and created_at is kept
 * strictly increasing inside a workspace so the chain order is the time order.
 *
 * - Editing any hashed field, deleting a row in the middle or reordering rows breaks verification.
 * - The actor (user id, IP, user agent) is bound through a digest kept in metadata._actor, so GDPR
 *   erasure can blank those fields (anonymiseAuditActor) without breaking the chain, while changing a
 *   row to point at a different user is still detected.
 * - Retention deletes the oldest rows and records the last deleted hash as the new anchor in an
 *   "audit.retention_purge" event, so verification knows where the chain legitimately starts.
 * - Rows written before the chain existed (hash null) are reported as "unchained" and skipped.
 * Limits: deleting the newest rows (truncating the tail) is not detectable without an external
 * copy of the head hash; export the log (CSV) or stream it to a SIEM for that.
 */
import crypto from "crypto";
import { Prisma, type AuditLog as AuditLogRow } from "@prisma/client";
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

export const AUDIT_PURGE_ACTION = "audit.retention_purge";
/** Metadata key holding the actor digest. Reserved: callers' metadata cannot set it. */
const ACTOR_KEY = "_actor";

function clientIp(request: Request | null | undefined): string | null {
  if (!request) return null;
  const fwd = request.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0] : request.headers.get("x-real-ip"))?.trim().slice(0, 64) || null;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** JSON with object keys sorted at every level (jsonb reorders keys, so the hash must not depend on order). */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  return JSON.stringify(value);
}

export function actorDigest(userId: string | null, ipAddress: string | null, userAgent: string | null): string {
  return sha256Hex(stableStringify([userId, ipAddress, userAgent]));
}

/** The fields a row's hash covers. */
export interface ChainedRow {
  id: string;
  workspaceId: string;
  action: string;
  details: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  createdAt: Date;
}

export function canonicalAuditRow(row: ChainedRow): string {
  return stableStringify({
    v: 1,
    id: row.id,
    workspaceId: row.workspaceId,
    action: row.action,
    details: row.details,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  });
}

export function computeAuditHash(prevHash: string | null, row: ChainedRow): string {
  return sha256Hex(`${prevHash ?? ""}${canonicalAuditRow(row)}`);
}

/** JSON-safe copy of caller metadata (drops functions, Dates → ISO strings) without the reserved key. */
function cleanMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {};
  const copy = JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>;
  delete copy[ACTOR_KEY];
  return copy;
}

type Tx = Prisma.TransactionClient;

/** Serialise chain writers of one workspace for the rest of the transaction. */
async function lockChain(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`audit:${workspaceId}`}, 0))`;
}

async function chainHead(tx: Tx, workspaceId: string): Promise<{ hash: string; createdAt: Date } | null> {
  const head = await tx.auditLog.findFirst({
    where: { workspaceId, hash: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { hash: true, createdAt: true },
  });
  return head?.hash ? { hash: head.hash, createdAt: head.createdAt } : null;
}

/** Retention anchor: the hash of the last row a retention purge deleted (the chain starts there). */
async function latestAnchor(tx: Tx | typeof prisma, workspaceId: string): Promise<string | null> {
  const purge = await tx.auditLog.findFirst({
    where: { workspaceId, action: AUDIT_PURGE_ACTION, hash: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { metadata: true },
  });
  const anchor = (purge?.metadata as { anchorHash?: unknown } | null)?.anchorHash;
  return typeof anchor === "string" ? anchor : null;
}

/** Append one chained row inside `tx` (caller holds the chain lock). */
async function appendChained(
  tx: Tx,
  input: {
    workspaceId: string;
    userId: string | null;
    action: string;
    details: string;
    targetType: string | null;
    targetId: string | null;
    metadata: Record<string, unknown>;
    ipAddress: string | null;
    userAgent: string | null;
  },
  headOverride?: { hash: string | null; createdAt: Date | null }
) {
  const head = headOverride ?? (await chainHead(tx, input.workspaceId));
  // An empty chain starts at the retention anchor (null for a brand-new workspace).
  const prevHash = headOverride ? headOverride.hash : head?.hash ?? (await latestAnchor(tx, input.workspaceId));
  const now = Date.now();
  // Strictly increasing per workspace (ms precision, like the column), so chain order == time order.
  const createdAt = new Date(head?.createdAt && head.createdAt.getTime() >= now ? head.createdAt.getTime() + 1 : now);
  const id = crypto.randomUUID();
  const metadata = { ...input.metadata, [ACTOR_KEY]: actorDigest(input.userId, input.ipAddress, input.userAgent) };
  const row: ChainedRow = {
    id,
    workspaceId: input.workspaceId,
    action: input.action,
    details: input.details,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata,
    createdAt,
  };
  const hash = computeAuditHash(prevHash, row);
  await tx.auditLog.create({
    data: {
      id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      action: input.action,
      details: input.details,
      targetType: input.targetType,
      targetId: input.targetId,
      metadata: metadata as Prisma.InputJsonObject,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      createdAt,
      prevHash,
      hash,
    },
  });
  return { id, hash, createdAt };
}

/** Record an audit event. Never throws: auditing must not break the action being audited. */
export async function logAudit(event: AuditEvent): Promise<void> {
  try {
    const userAgent = event.request?.headers.get("user-agent")?.slice(0, 300) ?? null;
    await prisma.$transaction(
      async (tx) => {
        await lockChain(tx, event.workspaceId);
        await appendChained(tx, {
          workspaceId: event.workspaceId,
          userId: event.userId ?? null,
          action: event.action.slice(0, 100),
          details: (event.details ?? "").slice(0, 1000),
          targetType: event.targetType ?? null,
          targetId: event.targetId ?? null,
          metadata: cleanMetadata(event.metadata),
          ipAddress: clientIp(event.request),
          userAgent,
        });
      },
      { timeout: 15_000, maxWait: 10_000 }
    );
  } catch (err) {
    console.error("[audit] failed to record", event.action, err instanceof Error ? err.message : err);
  }
}

// ─── Verification ────────────────────────────────────────────────────────────

export interface AuditVerifyProblem {
  id: string;
  createdAt: string;
  action: string;
  problem: "hash_mismatch" | "broken_link" | "actor_mismatch";
}

export interface AuditVerifyResult {
  ok: boolean;
  checked: number;
  /** Rows written before the chain existed (no hash). */
  unchained: number;
  firstProblem: AuditVerifyProblem | null;
  problems: number;
  headHash: string | null;
  verifiedAt: string;
}

const VERIFY_BATCH = 2000;

/**
 * Walk a workspace's chain oldest → newest and check every hash, every link and every actor digest.
 * Reads in batches so large logs do not load at once.
 */
export async function verifyAuditChain(workspaceId: string): Promise<AuditVerifyResult> {
  const unchained = await prisma.auditLog.count({ where: { workspaceId, hash: null } });
  // The oldest remaining row must link to the latest retention anchor (or to nothing).
  let expectedPrev: string | null = await latestAnchor(prisma, workspaceId);
  let checked = 0;
  let problems = 0;
  let firstProblem: AuditVerifyProblem | null = null;
  let cursor: { createdAt: Date; id: string } | null = null;

  const flag = (row: { id: string; createdAt: Date; action: string }, problem: AuditVerifyProblem["problem"]) => {
    problems++;
    if (!firstProblem) firstProblem = { id: row.id, createdAt: row.createdAt.toISOString(), action: row.action, problem };
  };

  for (;;) {
    const c: { createdAt: Date; id: string } | null = cursor;
    const rows: AuditLogRow[] = await prisma.auditLog.findMany({
      where: {
        workspaceId,
        hash: { not: null },
        ...(c ? { OR: [{ createdAt: { gt: c.createdAt } }, { createdAt: c.createdAt, id: { gt: c.id } }] } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: VERIFY_BATCH,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      checked++;
      if (row.prevHash !== expectedPrev) flag(row, "broken_link");
      const recomputed = computeAuditHash(row.prevHash, row);
      if (recomputed !== row.hash) flag(row, "hash_mismatch");
      else {
        const stored = (row.metadata as Record<string, unknown> | null)?.[ACTOR_KEY];
        // A row with no user is either a system event or anonymised by erasure; with a user the digest must match.
        if (row.userId !== null && stored !== actorDigest(row.userId, row.ipAddress, row.userAgent)) flag(row, "actor_mismatch");
      }
      expectedPrev = row.hash;
    }
    const last: AuditLogRow = rows[rows.length - 1];
    cursor = { createdAt: last.createdAt, id: last.id };
    if (rows.length < VERIFY_BATCH) break;
  }

  return {
    ok: problems === 0,
    checked,
    unchained,
    firstProblem,
    problems,
    headHash: expectedPrev,
    verifiedAt: new Date().toISOString(),
  };
}

// ─── Erasure and retention ──────────────────────────────────────────────────

/**
 * GDPR erasure: blank the actor fields (user id, IP, user agent) of a person's audit rows. The
 * digest in metadata._actor stays, so the chain still verifies; the person is no longer named.
 * Call this BEFORE deleting a user (the FK would otherwise null user_id and leave IP/agent behind).
 */
export async function anonymiseAuditActor(workspaceId: string | null, userId: string): Promise<number> {
  const { count } = await prisma.auditLog.updateMany({
    where: { userId, ...(workspaceId ? { workspaceId } : {}) },
    data: { userId: null, ipAddress: null, userAgent: null },
  });
  return count;
}

/**
 * Delete audit rows older than `cutoff` and record the purge as a new chained event whose metadata
 * carries the anchor (the last deleted row's hash), so verification accepts the shortened chain.
 * Runs under the chain lock so nothing is appended between the delete and the anchor.
 */
export async function purgeAuditLogsBefore(workspaceId: string, cutoff: Date): Promise<number> {
  return prisma.$transaction(
    async (tx) => {
      await lockChain(tx, workspaceId);
      const lastDeleted = await tx.auditLog.findFirst({
        where: { workspaceId, createdAt: { lt: cutoff }, hash: { not: null } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { hash: true },
      });
      const { count } = await tx.auditLog.deleteMany({ where: { workspaceId, createdAt: { lt: cutoff } } });
      if (count === 0) return 0;
      const head = await chainHead(tx, workspaceId);
      // The remaining chain starts right after the last deleted hashed row; keep the previous anchor if none was hashed.
      const anchorHash = lastDeleted?.hash ?? (await latestAnchor(tx, workspaceId));
      await appendChained(
        tx,
        {
          workspaceId,
          userId: null,
          action: AUDIT_PURGE_ACTION,
          details: `Retention removed ${count} audit entr${count === 1 ? "y" : "ies"} older than ${cutoff.toISOString().slice(0, 10)}`,
          targetType: "audit_log",
          targetId: null,
          metadata: { deleted: count, before: cutoff.toISOString(), anchorHash },
          ipAddress: null,
          userAgent: null,
        },
        head ? { hash: head.hash, createdAt: head.createdAt } : { hash: anchorHash, createdAt: null }
      );
      return count;
    },
    { timeout: 60_000, maxWait: 10_000 }
  );
}

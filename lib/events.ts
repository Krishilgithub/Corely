/**
 * Domain events (Wave 3). Features react to things that happened without being wired into each other:
 * workflows trigger on them, memory extraction and insights run on them.
 *
 *   await emitEvent("source.synced", { sourceId, runId, startedAt }, { workspaceId });   // anywhere
 *   registerEventHandler("source.synced", "memory.extract", async (payload, meta) => { … }); // in lib/jobs/register/<area>.ts
 *
 * emitEvent never runs handlers inline: it enqueues one `events.dispatch` job, and the job runner calls
 * every handler registered for that event type (each in its own try/catch, so one failing feature never
 * blocks another). Handlers must be idempotent: a dispatch can be retried.
 */
import { enqueue } from "@/lib/jobs/queue";

export type CorelyEventType =
  | "source.synced" // { sourceId, runId, startedAt, status } — documents of the source with indexedAt >= startedAt changed
  | "document.deleted" // { sourceId, documentIds }
  | "memory.created" // { memoryId, category, projectId }
  | "insight.created" // { insightId, kind, severity }
  | "chat.feedback" // { messageId, sessionId, feedback, reason }
  | "workflow.completed" // { workflowId, runId, status }
  | "approval.decided" // { approvalId, status }
  | (string & {});

export interface EventMeta {
  workspaceId: string;
  type: CorelyEventType;
  emittedAt: string;
}

export type EventHandler = (payload: Record<string, unknown>, meta: EventMeta) => Promise<void>;

export const EVENTS_DISPATCH_JOB = "events.dispatch";

const handlers = new Map<string, Map<string, EventHandler>>();

/** Register a handler (idempotent by name). Call from a lib/jobs/register/<area>.ts file. */
export function registerEventHandler(type: CorelyEventType, name: string, handler: EventHandler): void {
  let byName = handlers.get(type);
  if (!byName) handlers.set(type, (byName = new Map()));
  byName.set(name, handler);
}

export function registeredEventHandlers(type: CorelyEventType): string[] {
  return [...(handlers.get(type)?.keys() ?? [])];
}

/** Queue an event for its handlers. Never throws into the caller. */
export async function emitEvent(
  type: CorelyEventType,
  payload: Record<string, unknown>,
  options: { workspaceId: string; dedupeKey?: string }
): Promise<void> {
  try {
    await enqueue(
      EVENTS_DISPATCH_JOB,
      { type, payload, emittedAt: new Date().toISOString() },
      { workspaceId: options.workspaceId, dedupeKey: options.dedupeKey, maxAttempts: 3 }
    );
  } catch (err) {
    console.error("[events] could not queue", type, err instanceof Error ? err.message : err);
  }
}

/** The `events.dispatch` job: run every handler for the event; fail the job only if all of them failed. */
export async function dispatchEvent(job: { workspaceId: string | null; payload: unknown }): Promise<void> {
  const body = (job.payload ?? {}) as { type?: string; payload?: Record<string, unknown>; emittedAt?: string };
  if (!body.type || !job.workspaceId) return;
  const byName = handlers.get(body.type);
  if (!byName || byName.size === 0) return;
  const meta: EventMeta = { workspaceId: job.workspaceId, type: body.type, emittedAt: body.emittedAt ?? new Date().toISOString() };
  const errors: string[] = [];
  for (const [name, handler] of byName) {
    try {
      await handler(body.payload ?? {}, meta);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      console.error("[events] handler failed", body.type, name, err instanceof Error ? err.message : err);
    }
  }
  if (errors.length === byName.size) throw new Error(`All handlers failed for ${body.type}: ${errors.join("; ")}`);
}

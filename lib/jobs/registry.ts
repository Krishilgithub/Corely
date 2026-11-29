import type { Job } from "@prisma/client";

/** What a handler receives besides its payload. */
export interface JobHandlerContext {
  job: Job;
  workerId: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JobHandler<P = any> = (payload: P, ctx: JobHandlerContext) => Promise<unknown>;

const globalRegistry = globalThis as unknown as { corelyJobHandlers?: Map<string, JobHandler> };
const handlers: Map<string, JobHandler> = (globalRegistry.corelyJobHandlers ??= new Map());

/**
 * Register the function that runs jobs of `type`. Runners only claim types that have a handler, so a
 * type enqueued before its handler is registered simply waits. Registering again replaces the handler.
 * Built-in handlers are registered in lib/jobs/handlers.ts; add new ones there so every runner
 * (cron route, worker, inline kick) knows them.
 */
export function registerJobHandler<P = Record<string, unknown>>(type: string, handler: JobHandler<P>): void {
  handlers.set(type, handler as JobHandler);
}

export function getJobHandler(type: string): JobHandler | undefined {
  return handlers.get(type);
}

export function registeredJobTypes(): string[] {
  return [...handlers.keys()];
}

/** Tests only. */
export function clearJobHandlers(): void {
  handlers.clear();
}

/**
 * Queue a bot answer and start it right after the HTTP response (Next.js `after`), like the manual
 * sync route does. Chat tools want their webhook answered within seconds (Slack 3 s, Bot Framework
 * 15 s); the answer itself takes longer. If the inline run cannot start (outside a request, or
 * JOBS_RUN_INLINE=false) the job waits for the cron/worker runner instead.
 */
import { after } from "next/server";
import { enqueue, runJobById, defaultWorkerId } from "@/lib/jobs/queue";

export async function enqueueBotJob(
  type: string,
  payload: Record<string, unknown>,
  options: { dedupeKey?: string; workspaceId?: string | null }
): Promise<{ id: string; deduped: boolean }> {
  const job = await enqueue(type, payload, { dedupeKey: options.dedupeKey, workspaceId: options.workspaceId ?? null, maxAttempts: 1 });
  if (!job.deduped && job.status === "queued" && process.env.JOBS_RUN_INLINE !== "false") {
    try {
      after(async () => {
        try {
          const { registerBuiltInJobHandlers } = await import("@/lib/jobs/handlers");
          registerBuiltInJobHandlers();
          await runJobById(job.id, defaultWorkerId("bot"));
        } catch (err) {
          console.error("[bots] inline run failed:", err instanceof Error ? err.message : "error");
        }
      });
    } catch {
      // Not inside a request: the runner picks the job up.
    }
  }
  return { id: job.id, deduped: job.deduped };
}

/**
 * Start demo syncs right away: queue a `source.sync` job per source and run them in parallel after
 * the response (like the manual sync route), so the Pipeline page shows documents arrive live.
 * Server routes only (uses next/server `after`).
 */
import { after } from "next/server";
import { enqueueSourceSync, registerBuiltInJobHandlers, runJobById, defaultWorkerId } from "@/lib/jobs";

export async function startDemoSyncs(sources: Array<{ id: string; workspaceId: string }>): Promise<number> {
  const queued: string[] = [];
  for (const source of sources) {
    const job = await enqueueSourceSync(source, "manual");
    if (job.status === "queued") queued.push(job.id);
  }
  if (queued.length && process.env.JOBS_RUN_INLINE !== "false" && !process.env.VITEST) {
    after(async () => {
      try {
        registerBuiltInJobHandlers();
        await Promise.allSettled(queued.map((id) => runJobById(id, defaultWorkerId("inline"))));
      } catch (err) {
        // The jobs stay queued and the cron/worker picks them up.
        console.error("[demo] inline sync failed:", err instanceof Error ? err.message : err);
      }
    });
  }
  return queued.length;
}

/** Map the usual auth errors to responses for the demo routes. */
export function demoRouteError(error: unknown, route: string): Response {
  const message = error instanceof Error ? error.message : "";
  if (message === "Forbidden: Insufficient permissions") return Response.json({ success: false, error: "You don't have permission to do that here." }, { status: 403 });
  if (message === "Unauthorized" || message === "User not found") return Response.json({ success: false, error: "Unauthorized" }, { status: 401 });
  console.error(`${route} error:`, message || error);
  return Response.json({ success: false, error: "Internal Server Error" }, { status: 500 });
}

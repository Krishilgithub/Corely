/**
 * Noviant background worker (Docker / self-hosting). `npm run worker`
 *
 * A long-running loop over the same Postgres job queue the cron route uses (lib/jobs): every
 * WORKER_TICK_MS it runs the scheduler tick, then claims and runs due jobs. Several workers can run
 * side by side: jobs are claimed with FOR UPDATE SKIP LOCKED and everything the scheduler queues is
 * deduped. No Redis needed. On SIGTERM/SIGINT it stops claiming and lets the current job finish.
 *
 * Env: DATABASE_URL (required), WORKER_CONCURRENCY (default 2), WORKER_TICK_MS (default 15000),
 * plus whatever the job handlers need (OPENAI_API_KEY, provider OAuth secrets, ENCRYPTION_KEY…).
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

const TICK_MS = Number(process.env.WORKER_TICK_MS) || 15_000;
const CONCURRENCY = Math.max(1, Number(process.env.WORKER_CONCURRENCY) || 2);
// Long enough to drain a backlog, short enough to run the scheduler regularly.
const BUDGET_MS = 60_000;

let stopping = false;
let wake: (() => void) | null = null;

function sleep(ms: number) {
  return new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(t);
      resolve();
    };
  });
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("[Worker] DATABASE_URL is not set. The worker needs the app database.");
    process.exit(1);
  }

  const { runCron, defaultWorkerId } = await import("../lib/jobs");
  const { prisma } = await import("../lib/db");
  const workerId = defaultWorkerId("worker");
  console.log(`[Worker] Started ${workerId} (concurrency ${CONCURRENCY}, tick ${TICK_MS} ms)`);

  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[Worker] ${signal}: finishing the current job, then exiting`);
    wake?.();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  while (!stopping) {
    try {
      const result = await runCron({ budgetMs: BUDGET_MS, workerId, concurrency: CONCURRENCY });
      const { jobs, scheduler } = result;
      if (jobs.claimed > 0 || scheduler.syncsQueued > 0 || scheduler.staleRunsFailed > 0 || jobs.recovered > 0) {
        console.log(`[Worker] ${JSON.stringify(result)}`);
      }
    } catch (err) {
      console.error("[Worker] Pass failed:", err instanceof Error ? err.message : err);
    }
    if (!stopping) await sleep(TICK_MS);
  }

  await prisma.$disconnect().catch(() => undefined);
  console.log("[Worker] Stopped");
  process.exit(0);
}

main().catch(err => {
  console.error("[Worker] Crashed:", err);
  process.exit(1);
});

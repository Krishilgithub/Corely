/**
 * Re-sync sources through the job queue: `npx tsx scripts/reindex.ts [options]`
 *
 *   --source <id>   only this source (repeatable)
 *   --type <type>   only sources of this type (google_drive, notion, gmail, github, slack, linear)
 *   --force         clear content hashes first, so every document is re-chunked and re-embedded
 *                   (needed after changing EMBEDDING_MODEL in lib/embeddings.ts)
 *   --run           also run the queued syncs in this process instead of waiting for the worker/cron
 *
 * Without --run it only queues `source.sync` jobs (deduped per source) and exits.
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

function parseArgs(argv: string[]) {
  const out = { sources: [] as string[], type: null as string | null, force: false, run: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--source") out.sources.push(argv[++i]);
    else if (arg === "--type") out.type = argv[++i];
    else if (arg === "--force") out.force = true;
    else if (arg === "--run") out.run = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { prisma } = await import("../lib/db");
  const jobs = await import("../lib/jobs");

  const sources = await prisma.source.findMany({
    where: {
      type: args.type ? args.type : { in: jobs.SYNCABLE_SOURCE_TYPES },
      ...(args.sources.length > 0 ? { id: { in: args.sources } } : {}),
    },
    select: { id: true, name: true, type: true, workspaceId: true },
  });
  if (sources.length === 0) {
    console.log("No matching sources.");
    await prisma.$disconnect();
    return;
  }

  if (args.force) {
    const { count } = await prisma.document.updateMany({
      where: { sourceId: { in: sources.map(s => s.id) } },
      data: { contentHash: null, indexStatus: "pending" },
    });
    console.log(`Cleared content hashes on ${count} documents.`);
  }

  for (const source of sources) {
    const job = await jobs.enqueueSourceSync(source, "manual");
    console.log(`${job.deduped ? "Already queued" : "Queued"}: ${source.name} (${source.type}, ${source.id}) job ${job.id}`);
  }

  if (args.run) {
    jobs.registerBuiltInJobHandlers();
    const workerId = jobs.defaultWorkerId("reindex");
    // Keep going until no source.sync job is due (retries scheduled later are left to the worker).
    for (;;) {
      const summary = await jobs.runDueJobs({ budgetMs: 10 * 60_000, workerId, types: [jobs.SOURCE_SYNC_JOB] });
      console.log(JSON.stringify(summary));
      if (summary.claimed === 0) break;
    }
  }

  await prisma.$disconnect();
}

main().catch(err => {
  console.error("Reindex failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});

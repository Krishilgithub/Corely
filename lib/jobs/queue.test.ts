import { afterAll, afterEach, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import {
  enqueue,
  claimJobs,
  runDueJobs,
  recoverStuckJobs,
  jobBackoffMs,
  PermanentJobError,
  RescheduleJobError,
} from "./queue";
import { registerJobHandler } from "./registry";

describeDb("job queue (Postgres)", () => {
  // Unique job types per test so other suites sharing the database are never touched.
  let type: string;
  const created: string[] = [];

  beforeEach(() => {
    type = `test.a3.${randomUUID().slice(0, 8)}`;
    created.push(type);
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { type: { in: created } } });
  });
  afterAll(async () => {
    await prisma.job.deleteMany({ where: { type: { startsWith: "test.a3." } } });
  });

  it("dedupes active jobs by key and lets the key be reused after the job finishes", async () => {
    const key = `${type}:k`;
    const first = await enqueue(type, { n: 1 }, { dedupeKey: key });
    const second = await enqueue(type, { n: 2 }, { dedupeKey: key });
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(second.id).toBe(first.id);

    registerJobHandler(type, async () => undefined);
    const summary = await runDueJobs({ budgetMs: 5000, workerId: "w1", types: [type] });
    expect(summary.succeeded).toBe(1);

    const done = await prisma.job.findUniqueOrThrow({ where: { id: first.id } });
    expect(done.status).toBe("succeeded");
    expect(done.dedupeKey).toBeNull();
    expect(done.finishedAt).not.toBeNull();

    const third = await enqueue(type, { n: 3 }, { dedupeKey: key });
    expect(third.deduped).toBe(false);
    expect(third.id).not.toBe(first.id);
  });

  it("pulls a queued deduped job forward when asked to run sooner", async () => {
    const later = new Date(Date.now() + 3600_000);
    const job = await enqueue(type, {}, { dedupeKey: `${type}:f`, runAt: later });
    const again = await enqueue(type, {}, { dedupeKey: `${type}:f` });
    expect(again.deduped).toBe(true);
    expect(again.runAt.getTime()).toBeLessThan(later.getTime());
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.runAt.getTime()).toBeLessThan(later.getTime());
  });

  it("claims each job once across concurrent workers (SKIP LOCKED) and skips future jobs", async () => {
    for (let i = 0; i < 6; i++) await enqueue(type, { i });
    await enqueue(type, { future: true }, { runAt: new Date(Date.now() + 3600_000) });

    const [a, b, c] = await Promise.all([
      claimJobs({ workerId: "wa", limit: 4, types: [type] }),
      claimJobs({ workerId: "wb", limit: 4, types: [type] }),
      claimJobs({ workerId: "wc", limit: 4, types: [type] }),
    ]);
    const ids = [...a, ...b, ...c].map(j => j.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const job of [...a, ...b, ...c]) {
      expect(job.status).toBe("running");
      expect(job.attempts).toBe(1);
      expect(job.lockedBy).toMatch(/^w[abc]$/);
    }
  });

  it("retries with exponential backoff, then marks the job dead after maxAttempts", async () => {
    registerJobHandler(type, async () => {
      throw new Error("provider down");
    });
    const job = await enqueue(type, {}, { maxAttempts: 2, dedupeKey: `${type}:d` });

    const s1 = await runDueJobs({ budgetMs: 5000, workerId: "w1", types: [type] });
    expect(s1.retried).toBe(1);
    let row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("queued");
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe("provider down");
    const delay = row.runAt.getTime() - Date.now();
    expect(delay).toBeGreaterThan(10_000); // base 30 s with 50–100% jitter
    expect(delay).toBeLessThanOrEqual(30_000);

    // Make it due again and run the last attempt.
    await prisma.job.update({ where: { id: job.id }, data: { runAt: new Date(Date.now() - 1000) } });
    const s2 = await runDueJobs({ budgetMs: 5000, workerId: "w1", types: [type] });
    expect(s2.dead).toBe(1);
    row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(2);
    expect(row.dedupeKey).toBeNull();
  });

  it("backoff grows per attempt and is capped at one hour", () => {
    expect(jobBackoffMs(1, () => 1)).toBe(30_000);
    expect(jobBackoffMs(2, () => 1)).toBe(60_000);
    expect(jobBackoffMs(3, () => 0)).toBe(60_000);
    expect(jobBackoffMs(50, () => 1)).toBe(3_600_000);
  });

  it("fails permanently without retrying on PermanentJobError", async () => {
    registerJobHandler(type, async () => {
      throw new PermanentJobError("bad payload");
    });
    const job = await enqueue(type, {}, { maxAttempts: 5 });
    const s = await runDueJobs({ budgetMs: 5000, workerId: "w1", types: [type] });
    expect(s.failed).toBe(1);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(1);
  });

  it("reschedules without spending an attempt", async () => {
    registerJobHandler(type, async () => {
      throw new RescheduleJobError(60_000, "busy");
    });
    const job = await enqueue(type, {});
    const s = await runDueJobs({ budgetMs: 5000, workerId: "w1", types: [type] });
    expect(s.rescheduled).toBe(1);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("queued");
    expect(row.attempts).toBe(0);
    expect(row.runAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
  });

  it("recovers jobs whose worker died (expired lock), and buries them when out of attempts", async () => {
    const retryable = await enqueue(type, {}, { maxAttempts: 3 });
    const exhausted = await enqueue(type, {}, { maxAttempts: 1, dedupeKey: `${type}:x` });
    const longAgo = new Date(Date.now() - 2 * 3600_000);
    await prisma.job.update({ where: { id: retryable.id }, data: { status: "running", attempts: 1, lockedAt: longAgo, lockedBy: "dead-worker" } });
    await prisma.job.update({ where: { id: exhausted.id }, data: { status: "running", attempts: 1, lockedAt: longAgo, lockedBy: "dead-worker" } });

    const recovered = await recoverStuckJobs(3600_000);
    expect(recovered).toBeGreaterThanOrEqual(2);

    const r1 = await prisma.job.findUniqueOrThrow({ where: { id: retryable.id } });
    expect(r1.status).toBe("queued");
    expect(r1.lockedBy).toBeNull();
    expect(r1.lastError).toMatch(/Lock expired/);
    const r2 = await prisma.job.findUniqueOrThrow({ where: { id: exhausted.id } });
    expect(r2.status).toBe("dead");
    expect(r2.dedupeKey).toBeNull();
  });

  it("leaves jobs with a fresh lock alone", async () => {
    const job = await enqueue(type, {});
    await prisma.job.update({ where: { id: job.id }, data: { status: "running", attempts: 1, lockedAt: new Date(), lockedBy: "alive" } });
    await recoverStuckJobs(3600_000);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("running");
    expect(row.lockedBy).toBe("alive");
  });
});

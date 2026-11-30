/** Scheduler tick safety net: the self-rescheduling workflows.schedule job is re-queued if it was lost. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const jobCount = vi.fn();
const workflowFindFirst = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { job: { count: jobCount }, workflow: { findFirst: workflowFindFirst } } }));
const ensureSchedulerQueued = vi.fn(async () => {});
vi.mock("@/lib/workflows/triggers", () => ({ ensureSchedulerQueued, WORKFLOW_SCHEDULE_JOB: "workflows.schedule" }));

const { ensureWorkflowScheduler } = await import("./scheduler");

describe("ensureWorkflowScheduler", () => {
  beforeEach(() => {
    jobCount.mockReset();
    workflowFindFirst.mockReset();
    ensureSchedulerQueued.mockClear();
  });

  it("does nothing while a scheduler job is queued or running", async () => {
    jobCount.mockResolvedValue(1);
    expect(await ensureWorkflowScheduler()).toBe(false);
    expect(jobCount).toHaveBeenCalledWith({ where: { type: "workflows.schedule", status: { in: ["queued", "running"] } } });
    expect(ensureSchedulerQueued).not.toHaveBeenCalled();
  });

  it("does nothing when no enabled workflow has a next run", async () => {
    jobCount.mockResolvedValue(0);
    workflowFindFirst.mockResolvedValue(null);
    expect(await ensureWorkflowScheduler()).toBe(false);
    expect(ensureSchedulerQueued).not.toHaveBeenCalled();
  });

  it("re-queues the scheduler for the earliest due workflow when the chain was lost", async () => {
    const next = new Date("2026-12-01T09:00:00Z");
    jobCount.mockResolvedValue(0);
    workflowFindFirst.mockResolvedValue({ nextRunAt: next });
    expect(await ensureWorkflowScheduler()).toBe(true);
    expect(workflowFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { enabled: true, nextRunAt: { not: null } }, orderBy: { nextRunAt: "asc" } }));
    expect(ensureSchedulerQueued).toHaveBeenCalledWith(next);
  });
});

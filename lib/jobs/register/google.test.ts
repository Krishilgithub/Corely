/** google.drive_continue: queues the next Drive sync, and waits while the previous run is still finishing. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ source: null as null | { id: string; workspaceId: string; type: string }, job: { id: "j", deduped: false, status: "queued" } }));
vi.mock("@/lib/db", () => ({ prisma: { source: { findUnique: vi.fn(async () => state.source) } } }));
vi.mock("../source-sync", () => ({ enqueueSourceSync: vi.fn(async () => state.job) }));
vi.mock("../queue", () => ({
  enqueue: vi.fn(async () => ({ id: "c", deduped: false })),
  RescheduleJobError: class RescheduleJobError extends Error {
    constructor(readonly delayMs: number, message?: string) {
      super(message);
    }
  },
}));

const { enqueueSourceSync } = await import("../source-sync");
const { enqueue } = await import("../queue");
const { handleDriveContinue, scheduleDriveContinuation } = await import("./google");

describe("Drive continuation job", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.source = { id: "s1", workspaceId: "w1", type: "google_drive" };
    state.job = { id: "j", deduped: false, status: "queued" };
  });

  it("is scheduled once per source, a minute later", async () => {
    await scheduleDriveContinuation({ id: "s1", workspaceId: "w1" });
    expect(enqueue).toHaveBeenCalledWith("google.drive_continue", { sourceId: "s1" }, expect.objectContaining({ dedupeKey: "google.drive_continue:s1", workspaceId: "w1" }));
  });

  it("queues the next sync of the Drive source", async () => {
    await handleDriveContinue({ sourceId: "s1" });
    expect(enqueueSourceSync).toHaveBeenCalledWith(state.source, "schedule");
  });

  it("retries shortly while the previous run is still running", async () => {
    state.job = { id: "j", deduped: true, status: "running" };
    await expect(handleDriveContinue({ sourceId: "s1" })).rejects.toMatchObject({ delayMs: 60_000 });
  });

  it("ignores missing and non-Drive sources", async () => {
    state.source = null;
    await handleDriveContinue({ sourceId: "s1" });
    state.source = { id: "s1", workspaceId: "w1", type: "gmail" };
    await handleDriveContinue({ sourceId: "s1" });
    await handleDriveContinue({});
    expect(enqueueSourceSync).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const runCron = vi.fn();
vi.mock("@/lib/jobs", () => ({
  runCron: (...a: unknown[]) => runCron(...a),
  defaultWorkerId: (p: string) => `${p}:test`,
}));

const { GET, POST } = await import("./route");

const SECRET = "test-cron-secret-0123456789"; // gitleaks:allow (fake test value)
const req = (method: string, auth?: string) =>
  new NextRequest("http://test/api/cron/run", { method, headers: auth ? { authorization: auth } : {} });

describe("/api/cron/run auth", () => {
  const original = process.env.CRON_SECRET;
  beforeEach(() => {
    runCron.mockReset();
    runCron.mockResolvedValue({ scheduler: { syncsQueued: 0 }, jobs: { claimed: 0 }, durationMs: 1 });
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    process.env.CRON_SECRET = original;
  });

  it("is off (503) when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req("GET", "Bearer anything"));
    expect(res.status).toBe(503);
    expect(runCron).not.toHaveBeenCalled();
  });

  it("rejects a missing or wrong bearer token", async () => {
    for (const auth of [undefined, "Bearer wrong", `Basic ${SECRET}`, SECRET, `Bearer ${SECRET}x`]) {
      const res = await POST(req("POST", auth));
      expect(res.status).toBe(401);
    }
    expect(runCron).not.toHaveBeenCalled();
  });

  it("runs the scheduler and jobs with the right token (GET for Vercel Cron, POST for pg_cron)", async () => {
    for (const handler of [GET, POST]) {
      const res = await handler(req(handler === GET ? "GET" : "POST", `Bearer ${SECRET}`));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
    }
    expect(runCron).toHaveBeenCalledTimes(2);
    expect(runCron.mock.calls[0][0]).toMatchObject({ budgetMs: 50_000, workerId: "cron:test" });
  });

  it("does not leak internal errors", async () => {
    runCron.mockRejectedValue(new Error("connection string postgres://user:pw@host"));
    const res = await GET(req("GET", `Bearer ${SECRET}`));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("postgres://");
  });
});

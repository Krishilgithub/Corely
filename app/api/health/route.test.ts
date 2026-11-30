import { afterEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: (...args: unknown[]) => queryRaw(...args) } }));

import { GET } from "./route";
import { setLogSink } from "@/lib/logger";

afterEach(() => {
  queryRaw.mockReset();
  setLogSink(null);
});

describe("GET /api/health", () => {
  it("returns 200 with version and DB latency when the database answers", async () => {
    queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.status).toBe("ok");
    expect(body.data.checks.database.ok).toBe(true);
    expect(typeof body.data.version).toBe("string");
  });

  it("returns 503 without error details when the database is down", async () => {
    setLogSink(() => {});
    queryRaw.mockRejectedValue(new Error("connect ECONNREFUSED db.internal:5432 password=hunter2"));
    const res = await GET();
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain("Database unreachable");
    expect(text).not.toMatch(/ECONNREFUSED|db\.internal|hunter2|DATABASE_URL/);
  });
});

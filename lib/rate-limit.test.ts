/**
 * DB-backed fixed-window rate limiter. DB test: run against corely_test.
 */
import { afterAll, expect, it } from "vitest";
import { randomUUID } from "crypto";
import { describeDb } from "@/lib/test-utils";
import { checkRateLimit, clientIp, emailKey, rateLimit, resetRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";

const prefix = `a1-test:${randomUUID()}`;

describeDb("lib/rate-limit (Postgres)", () => {
  afterAll(async () => {
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: prefix } } });
  });

  it("allows up to the limit in a window, then refuses", async () => {
    const key = `${prefix}:basic`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rateLimit({ key, limit: 3, windowSec: 60 }));
    expect(results.map((r) => r.success)).toEqual([true, true, true, false]);
    expect(results[2].remaining).toBe(0);
    expect(results[3].retryAfterSec).toBeGreaterThan(0);
    expect(results[3].retryAfterSec).toBeLessThanOrEqual(60);
  });

  it("starts a fresh window once the old one has passed", async () => {
    const key = `${prefix}:reset`;
    await rateLimit({ key, limit: 1, windowSec: 60 });
    expect((await rateLimit({ key, limit: 1, windowSec: 60 })).success).toBe(false);
    await prisma.rateLimitBucket.update({ where: { key }, data: { resetAt: new Date(Date.now() - 1000) } });
    const fresh = await rateLimit({ key, limit: 1, windowSec: 60 });
    expect(fresh.success).toBe(true);
    const row = await prisma.rateLimitBucket.findUniqueOrThrow({ where: { key } });
    expect(row.count).toBe(1);
  });

  it("counts concurrent hits atomically", async () => {
    const key = `${prefix}:concurrent`;
    const all = await Promise.all(Array.from({ length: 20 }, () => rateLimit({ key, limit: 10, windowSec: 60 })));
    expect(all.filter((r) => r.success)).toHaveLength(10);
    const row = await prisma.rateLimitBucket.findUniqueOrThrow({ where: { key } });
    expect(row.count).toBe(20);
  });

  it("checkRateLimit reads without counting; resetRateLimit clears", async () => {
    const key = `${prefix}:peek`;
    expect((await checkRateLimit({ key, limit: 2 })).success).toBe(true);
    await rateLimit({ key, limit: 2, windowSec: 60 });
    await rateLimit({ key, limit: 2, windowSec: 60 });
    expect((await checkRateLimit({ key, limit: 2 })).success).toBe(false);
    expect((await checkRateLimit({ key, limit: 2 })).success).toBe(false);
    const row = await prisma.rateLimitBucket.findUniqueOrThrow({ where: { key } });
    expect(row.count).toBe(2);
    await resetRateLimit(key);
    expect((await checkRateLimit({ key, limit: 2 })).success).toBe(true);
  });

  it("supports the older positional signature", async () => {
    const key = `${prefix}:legacy`;
    expect((await rateLimit(key, 1, 60)).success).toBe(true);
    expect((await rateLimit(key, 1, 60)).success).toBe(false);
  });
});

it("clientIp takes the first x-forwarded-for entry, then x-real-ip", () => {
  expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }))).toBe("203.0.113.5");
  expect(clientIp(new Headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
  expect(clientIp(new Headers())).toBe("unknown");
});

it("emailKey is case-insensitive and doesn't contain the address", () => {
  expect(emailKey("Jane@Example.com ")).toBe(emailKey("jane@example.com"));
  expect(emailKey("jane@example.com")).not.toContain("jane");
});

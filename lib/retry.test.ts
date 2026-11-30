import { describe, it, expect, vi, afterEach } from "vitest";
import { withRetry, backoffDelay, parseRetryAfter, retryAfterMs, isTransientError, fetchWithRetry, HttpError, retryPolicyFor, isRetryableWriteError } from "./retry";

const noSleep = () => Promise.resolve();

describe("backoffDelay", () => {
  it("grows exponentially and is capped", () => {
    expect(backoffDelay(0, 100, 10_000, () => 1)).toBe(100);
    expect(backoffDelay(3, 100, 10_000, () => 1)).toBe(800);
    expect(backoffDelay(20, 100, 10_000, () => 1)).toBe(10_000);
    expect(backoffDelay(3, 100, 10_000, () => 0)).toBe(0);
  });
});

describe("Retry-After parsing", () => {
  it("reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:10 GMT", now)).toBe(10_000);
    expect(parseRetryAfter("garbage")).toBeNull();
  });

  it("reads headers from SDK-style errors", () => {
    expect(retryAfterMs({ status: 429, headers: new Headers({ "retry-after": "2" }) })).toBe(2000);
    expect(retryAfterMs({ response: { status: 429, headers: { "Retry-After": "1" } } })).toBe(1000);
    expect(retryAfterMs({ headers: new Headers({ "retry-after-ms": "250" }) })).toBe(250);
    expect(retryAfterMs(new HttpError("x", 429, 1234))).toBe(1234);
  });
});

describe("isTransientError", () => {
  it("retries rate limits, 5xx and network errors but not auth errors", () => {
    expect(isTransientError({ status: 429 })).toBe(true);
    expect(isTransientError({ status: 503 })).toBe(true);
    expect(isTransientError({ status: 401 })).toBe(false);
    expect(isTransientError({ status: 404 })).toBe(false);
    expect(isTransientError(Object.assign(new Error("boom"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransientError(new Error("Slack API HTTP error: 429"))).toBe(true);
    expect(isTransientError(new Error("401 Re-Auth Required"))).toBe(false);
  });
});

describe("withRetry", () => {
  it("retries transient errors until success", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw { status: 503 };
        return "ok";
      },
      { sleep: noSleep }
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry non-retryable errors", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 401 });
    await expect(withRetry(fn, { sleep: noSleep })).rejects.toEqual({ status: 401 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("stops after the retry budget", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 500 });
    await expect(withRetry(fn, { retries: 2, sleep: noSleep })).rejects.toEqual({ status: 500 });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("waits as long as Retry-After asks, and fails fast past maxRetryAfterMs", async () => {
    const waits: number[] = [];
    let calls = 0;
    await withRetry(
      async () => {
        if (calls++ === 0) throw new HttpError("429", 429, 1500);
        return 1;
      },
      { sleep: async ms => void waits.push(ms) }
    );
    expect(waits).toEqual([1500]);

    const fn = vi.fn().mockRejectedValue(new HttpError("429", 429, 120_000));
    await expect(withRetry(fn, { sleep: noSleep, maxRetryAfterMs: 60_000 })).rejects.toBeInstanceOf(HttpError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("fetchWithRetry", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retries 429 then returns the successful response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("slow down", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchWithRetry("https://example.test/api", undefined, { sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns 4xx responses without retrying", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("no", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchWithRetry("https://example.test/api", undefined, { sleep: noSleep });
    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns the last 5xx response once retries run out", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchWithRetry("https://example.test/api", undefined, { retries: 1, sleep: noSleep });
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("retry policy for writes", () => {
  it("retries a POST only when the provider did not act", () => {
    const policy = retryPolicyFor("POST");
    expect(policy(new HttpError("x", 429))).toBe(true);
    expect(policy(new HttpError("x", 503))).toBe(true);
    expect(policy(new HttpError("x", 500))).toBe(false);
    expect(policy(new HttpError("x", 502))).toBe(false);
    expect(policy(new HttpError("x", 504))).toBe(false);
    expect(policy(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(false);
    expect(policy(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isRetryableWriteError(new Error("fetch failed"))).toBe(false);
  });

  it("keeps full retries for reads, read-only POSTs and keyed writes", () => {
    for (const policy of [retryPolicyFor("GET"), retryPolicyFor("PUT"), retryPolicyFor("DELETE"), retryPolicyFor("POST", { readOnly: true }), retryPolicyFor("POST", { idempotencyKey: true })]) {
      expect(policy(new HttpError("x", 500))).toBe(true);
    }
  });

  it("fetchWithRetry does not repeat a POST after a 500", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchWithRetry("https://example.test/api", { method: "POST", body: "{}" }, { retries: 3, sleep: noSleep });
    expect(res.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });

describe("apiFetch GET cache (browser)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let api: typeof import("./client-api");

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("window", {});
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ok({ n: fetchMock.mock.calls.length, method: init?.method ?? "GET", list: [3, 1, 2] }));
    vi.stubGlobal("fetch", fetchMock);
    api = await import("./client-api");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shares one request between identical GETs in flight and reuses the result briefly", async () => {
    const [a, b] = await Promise.all([api.apiFetch("/api/x"), api.apiFetch("/api/x")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    await api.apiFetch("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2500);
    await api.apiFetch("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives each caller its own copy", async () => {
    const a = await api.apiFetch<{ list: number[] }>("/api/x");
    a.list.sort();
    const b = await api.apiFetch<{ list: number[] }>("/api/x");
    expect(b.list).toEqual([3, 1, 2]);
  });

  it("a change clears the cache; no-store always goes to the network", async () => {
    await api.apiFetch("/api/x");
    await api.apiFetch("/api/x", { method: "POST", json: {} });
    await api.apiFetch("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await api.apiFetch("/api/x", { cache: "no-store" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    api.invalidateApiCache();
    await api.apiFetch("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("does not cache failures", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ success: false, error: "nope" }), { status: 500 }));
    await expect(api.apiFetch("/api/y")).rejects.toThrow();
    await api.apiFetch("/api/y");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

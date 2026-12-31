/**
 * Clean-up when a source is disconnected: the Drive push channel is stopped and the GitHub
 * repository webhooks Noviant created are deleted. Both are best effort and never throw.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("googleapis", async () => (await import("./google-test-harness")).googleapisMock());
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));

import { googleError, googleFakes, invalidGrantError, looseFn, resetFakes } from "./google-test-harness";
import { stopDriveWatch } from "./google-drive";
import { createdRepoHooks, removeCreatedRepoHooks } from "./github-webhooks";

const env = { ...process.env };
afterAll(() => {
  process.env = env;
});

describe("stopDriveWatch", () => {
  beforeEach(() => {
    resetFakes();
    process.env.GOOGLE_CLIENT_ID = "cid";
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  const source = (syncCursor: unknown) => ({ id: "src-1", accessToken: "a", refreshToken: "r", syncCursor: syncCursor as object });

  it("stops the stored channel with its id and resource id", async () => {
    const stop = looseFn(async () => ({}));
    googleFakes.drive = { channels: { stop } };
    const result = await stopDriveWatch(source({ driveChannel: { id: "chan-1", token: "tok", resourceId: "res-1", expiration: Date.now() + 1000 } }));
    expect(result).toBe("stopped");
    expect(stop).toHaveBeenCalledWith({ requestBody: { id: "chan-1", resourceId: "res-1" } });
  });

  it("does nothing without a channel", async () => {
    const stop = looseFn(async () => ({}));
    googleFakes.drive = { channels: { stop } };
    expect(await stopDriveWatch(source({}))).toBe("no_channel");
    expect(await stopDriveWatch(source({ driveChannel: { id: "c", token: "t" } }))).toBe("no_channel");
    expect(stop).not.toHaveBeenCalled();
  });

  it("treats an expired channel (404) as gone and never throws on other failures", async () => {
    googleFakes.drive = { channels: { stop: looseFn(async () => { throw googleError(404, "notFound"); }) } };
    const chan = { driveChannel: { id: "c", token: "t", resourceId: "r" } };
    expect(await stopDriveWatch(source(chan))).toBe("no_channel");

    googleFakes.drive = { channels: { stop: looseFn(async () => { throw googleError(500, "backendError"); }) } };
    expect(await stopDriveWatch(source(chan))).toBe("failed");

    // A revoked grant can't stop the channel; it expires on its own.
    googleFakes.authError = invalidGrantError();
    expect(await stopDriveWatch(source(chan))).toBe("failed");
  });
});

describe("removeCreatedRepoHooks", () => {
  const cursor = {
    version: 2,
    repos: {
      "1": { fullName: "acme/api", hookId: 11 },
      "2": { fullName: "acme/web", hookId: 22 },
      "3": { fullName: "acme/docs" }, // no hook (not an admin, or a hand-made hook)
    },
  };

  it("reads only the hooks Noviant created", () => {
    expect(createdRepoHooks(cursor)).toEqual([
      { fullName: "acme/api", hookId: 11 },
      { fullName: "acme/web", hookId: 22 },
    ]);
    expect(createdRepoHooks(null)).toEqual([]);
    expect(createdRepoHooks({ repos: { x: { fullName: "nope", hookId: 1 } } })).toEqual([]);
  });

  it("deletes each created hook with the source token; 404 counts as removed", async () => {
    const calls: Array<{ method: string; url: string; auth: string | null }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const headers = new Headers(init?.headers);
      calls.push({ method: init?.method ?? "GET", url: u, auth: headers.get("authorization") });
      if (u.endsWith("/hooks/22")) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } });
      return new Response(null, { status: 204 });
    });
    const result = await removeCreatedRepoHooks({ id: "src", accessToken: "gho_token", syncCursor: cursor }, { fetch: fetchImpl as typeof fetch, sleep: async () => {} });
    expect(result).toEqual({ removed: 2, failed: 0 });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "DELETE /repos/acme/api/hooks/11",
      "DELETE /repos/acme/web/hooks/22",
    ]);
    expect(calls.every((c) => c.auth === "token gho_token")).toBe(true);
  });

  it("never throws: failures are counted", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: "Must have admin rights" }), { status: 403, headers: { "content-type": "application/json" } }));
    const result = await removeCreatedRepoHooks({ id: "src", accessToken: "t", syncCursor: cursor }, { fetch: fetchImpl as unknown as typeof fetch, sleep: async () => {} });
    expect(result).toEqual({ removed: 0, failed: 2 });
    expect(await removeCreatedRepoHooks({ id: "src", accessToken: null, syncCursor: cursor })).toEqual({ removed: 0, failed: 2 });
    expect(await removeCreatedRepoHooks({ id: "src", accessToken: "t", syncCursor: {} })).toEqual({ removed: 0, failed: 0 });
  });
});

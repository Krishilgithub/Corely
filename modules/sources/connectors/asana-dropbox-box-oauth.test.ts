/** Token refresh for Asana/Dropbox/Box: Box's rotating refresh tokens, races, 401 retry, reconnect errors. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.BOX_CLIENT_ID = "box-client";
process.env.BOX_CLIENT_SECRET = "box-secret";
process.env.DROPBOX_APP_KEY = "dbx-key";
process.env.DROPBOX_APP_SECRET = "dbx-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import {
  BOX_OAUTH,
  DROPBOX_OAUTH,
  ProviderReconnectError,
  SkipLog,
  companyDomainOf,
  providerClientForSource,
  publicHttpsBase,
  refreshSourceToken,
  setSourceConfigEntry,
  mergeSourceConfig,
} from "./asana-dropbox-box-oauth";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noSleep = async () => {};

/** A fake Box: single-use refresh tokens, access tokens checked on every API call. */
function fakeBox() {
  const state = {
    refresh: new Map<string, number>([["r1", 1]]),
    valid: new Set<string>(["a1"]),
    refreshCalls: 0,
    bodies: [] as string[],
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === BOX_OAUTH.tokenUrl) {
      state.refreshCalls++;
      const body = new URLSearchParams(String(init?.body));
      state.bodies.push(String(init?.body));
      const token = body.get("refresh_token") ?? "";
      if (!state.refresh.has(token)) return json({ error: "invalid_grant" }, 400);
      state.refresh.delete(token); // single use
      const n = state.refreshCalls + 1;
      state.refresh.set(`r${n}`, n);
      state.valid.add(`a${n}`);
      return json({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 3600, token_type: "bearer" });
    }
    const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (!state.valid.has(auth)) return json({ type: "error", status: 401 }, 401);
    return json({ id: "u1", login: "me@acme.test" });
  };
  return { state, fetch: fetchImpl as typeof fetch };
}

describe("helpers", () => {
  it("SkipLog summarises skips and failures like the Drive connector", () => {
    const log = new SkipLog();
    expect(log.summary()).toEqual({});
    log.note("larger than the 25 MB limit");
    log.note("larger than the 25 MB limit");
    expect(log.summary()).toEqual({ status: undefined, error: "skipped 2 larger than the 25 MB limit." });
    log.failures = 1;
    expect(log.summary().status).toBe("partial");
  });
  it("only public https bases get webhooks; free-mail domains never become domain principals", () => {
    expect(publicHttpsBase("https://noviant.krishilagrawal.dev")).toBe(true);
    expect(publicHttpsBase("http://localhost:3200")).toBe(false);
    expect(publicHttpsBase("https://localhost")).toBe(false);
    expect(companyDomainOf("Ann@Acme.com")).toBe("acme.com");
    expect(companyDomainOf("ann@gmail.com")).toBeNull();
    expect(companyDomainOf(null)).toBeNull();
  });
});

describeDb("provider tokens (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  beforeAll(async () => {
    fx = await createWorkspaceFixture("box");
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(async () => {
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("a1"), refreshToken: encrypt("r1"), tokenExpiry: new Date(Date.now() + 3600_000), config: {} },
    });
  });

  it("refreshes an expiring Box token and saves the rotated refresh token", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { tokenExpiry: new Date(Date.now() + 60_000) } });
    const box = fakeBox();
    const client = await providerClientForSource(BOX_OAUTH, fx.source.id, { fetch: box.fetch, sleep: noSleep });
    expect(await client.json(`https://api.box.com/2.0/users/me`)).toMatchObject({ id: "u1" });
    expect(box.state.refreshCalls).toBe(1);
    expect(box.state.bodies[0]).toContain("client_id=box-client");
    const row = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(row.refreshToken!)).toBe("r2");
    expect(decrypt(row.accessToken!)).toBe("a2");
    expect(row.tokenExpiry!.getTime()).toBeGreaterThan(Date.now() + 3000_000);
    // The old refresh token is spent: a second refresh must use r2.
    await refreshSourceToken(BOX_OAUTH, fx.source.id, { fetch: box.fetch, sleep: noSleep });
    expect(decrypt((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).refreshToken!)).toBe("r3");
  });

  it("refreshes once on a 401 and retries the call", async () => {
    const box = fakeBox();
    box.state.valid.delete("a1"); // revoked early
    const client = await providerClientForSource(BOX_OAUTH, fx.source.id, { fetch: box.fetch, sleep: noSleep });
    const res = await client.fetch("https://api.box.com/2.0/users/me");
    expect(res.status).toBe(200);
    expect(box.state.refreshCalls).toBe(1);
  });

  it("uses the token another worker saved when our single-use refresh token was already spent", async () => {
    const box = fakeBox();
    // Another worker rotated r1 → r9 and saved it after we read the row.
    box.state.refresh.delete("r1");
    const original = box.fetch;
    let swapped = false;
    const racing = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!swapped && String(input) === BOX_OAUTH.tokenUrl) {
        swapped = true;
        await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: encrypt("a9"), refreshToken: encrypt("r9") } });
      }
      return original(input, init);
    }) as typeof fetch;
    expect(await refreshSourceToken(BOX_OAUTH, fx.source.id, { fetch: racing, sleep: noSleep })).toBe("a9");
  });

  it("a refused refresh asks the person to reconnect", async () => {
    const box = fakeBox();
    box.state.refresh.clear();
    box.state.valid.clear();
    const client = await providerClientForSource(BOX_OAUTH, fx.source.id, { fetch: box.fetch, sleep: noSleep });
    const err = await client.fetch("https://api.box.com/2.0/users/me").catch(e => e);
    expect(err).toBeInstanceOf(ProviderReconnectError);
    expect(err.message).toMatch(/Reconnect Box/);
  });

  it("keeps Dropbox's refresh token when the refresh answer has none", async () => {
    const fetchImpl = (async () => json({ access_token: "dbx-new", expires_in: 14400, token_type: "bearer" })) as unknown as typeof fetch;
    expect(await refreshSourceToken(DROPBOX_OAUTH, fx.source.id, { fetch: fetchImpl, sleep: noSleep })).toBe("dbx-new");
    const row = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(row.refreshToken!)).toBe("r1");
    expect(decrypt(row.accessToken!)).toBe("dbx-new");
  });

  it("config entries merge without clobbering other keys", async () => {
    await mergeSourceConfig(fx.source.id, { keep: 1 });
    await setSourceConfigEntry(fx.source.id, "hooks", "p1", { a: 1 });
    await setSourceConfigEntry(fx.source.id, "hooks", "p2", { b: 2 });
    await setSourceConfigEntry(fx.source.id, "hooks", "p1", null);
    expect((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config).toEqual({ keep: 1, hooks: { p2: { b: 2 } } });
  });
});

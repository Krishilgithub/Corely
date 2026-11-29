/**
 * OAuth state: opaque, hashed at rest, 10-minute expiry, single use, provider-bound,
 * and the callback must be completed by the same signed-in user and workspace.
 * DB test: run against corely_test.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import { describeDb } from "@/lib/test-utils";

// verifyOAuthCallback asks lib/auth-server who is signed in; the test decides.
const signedIn: { user: null | { id: string; workspaceId: string }; forbidden: boolean } = { user: null, forbidden: false };
vi.mock("@/lib/auth-server", () => ({
  auth: async () => {
    if (!signedIn.user) throw new Error("Unauthorized");
    return { user: signedIn.user, workspace: { id: signedIn.user.workspaceId }, session: null };
  },
  requirePermission: async () => {
    if (!signedIn.user) throw new Error("Unauthorized");
    if (signedIn.forbidden) throw new Error("Forbidden: Insufficient permissions");
    return signedIn.user;
  },
}));

const { prisma } = await import("@/lib/db");
const { createOAuthState, consumeOAuthState, verifyOAuthCallback, beginOAuthConnect, OAUTH_STATE_TTL_MS } =
  await import("@/lib/oauth-state");
const { sha256 } = await import("@/lib/rate-limit");

const tag = randomUUID().slice(0, 8);
let ws1 = "";
let ws2 = "";
let alice = "";
let mallory = "";

describeDb("lib/oauth-state", () => {
  beforeAll(async () => {
    ws1 = (await prisma.workspace.create({ data: { name: `A1 ${tag}`, slug: `a1-oauth-1-${tag}` } })).id;
    ws2 = (await prisma.workspace.create({ data: { name: `A1b ${tag}`, slug: `a1-oauth-2-${tag}` } })).id;
    alice = (await prisma.user.create({ data: { email: `a1-alice-${tag}@example.test`, workspaceId: ws1 } })).id;
    mallory = (await prisma.user.create({ data: { email: `a1-mallory-${tag}@example.test`, workspaceId: ws2 } })).id;
  });
  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: { in: [ws1, ws2] } } });
  });
  beforeEach(() => {
    signedIn.user = null;
    signedIn.forbidden = false;
  });

  it("is a random opaque value, stored only as its sha256, expiring in 10 minutes", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "slack" });
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.split(".")).toHaveLength(1); // not a JWT
    expect(Buffer.from(state, "base64url").toString("latin1")).not.toContain(alice);
    expect(await prisma.oAuthState.findFirst({ where: { stateHash: state } })).toBeNull();
    const row = await prisma.oAuthState.findUniqueOrThrow({ where: { stateHash: sha256(state) } });
    expect(row.userId).toBe(alice);
    const ttl = row.expiresAt.getTime() - row.createdAt.getTime();
    expect(Math.abs(ttl - OAUTH_STATE_TTL_MS)).toBeLessThan(5000);
  });

  it("can be consumed once only", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "notion", data: { a: 1 } });
    const row = await consumeOAuthState(state, "notion");
    expect(row?.userId).toBe(alice);
    expect(row?.consumedAt).not.toBeNull();
    expect(await consumeOAuthState(state, "notion")).toBeNull();
  });

  it("concurrent consumption lets exactly one request win", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "github" });
    const results = await Promise.all(Array.from({ length: 5 }, () => consumeOAuthState(state, "github")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("is refused after it expires", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "linear" });
    await prisma.oAuthState.update({
      where: { stateHash: sha256(state) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await consumeOAuthState(state, "linear")).toBeNull();
  });

  it("is bound to its provider, and unknown or junk states are refused", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "gmail" });
    expect(await consumeOAuthState(state, "google_drive")).toBeNull();
    expect(await consumeOAuthState(state, "gmail")).not.toBeNull();
    expect(await consumeOAuthState("made-up", "gmail")).toBeNull();
    expect(await consumeOAuthState("", "gmail")).toBeNull();
    expect(await consumeOAuthState("x".repeat(1000), "gmail")).toBeNull();
  });

  const params = (q: Record<string, string>) => new URLSearchParams(q);
  const location = (res: Response) => new URL(res.headers.get("location")!, "http://localhost");

  it("callback: succeeds for the same signed-in user and workspace", async () => {
    signedIn.user = { id: alice, workspaceId: ws1 };
    const begun = await beginOAuthConnect("slack");
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    const res = await verifyOAuthCallback(params({ code: "c", state: begun.state }), "slack");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.userId).toBe(alice);
      expect(res.workspaceId).toBe(ws1);
      expect(res.code).toBe("c");
    }
    // replay
    const replay = await verifyOAuthCallback(params({ code: "c", state: begun.state }), "slack");
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(location(replay.response).searchParams.get("error")).toBe("invalid_state");
  });

  it("callback: a different signed-in user (connector injection) is refused and the state is burned", async () => {
    // Mallory starts a flow in her workspace and gets Alice to finish it.
    const state = await createOAuthState({ userId: mallory, workspaceId: ws2, provider: "slack" });
    signedIn.user = { id: alice, workspaceId: ws1 };
    const res = await verifyOAuthCallback(params({ code: "c", state }), "slack");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(location(res.response).pathname).toBe("/dashboard/sources");
      expect(location(res.response).searchParams.get("error")).toBe("user_not_found");
    }
    signedIn.user = { id: mallory, workspaceId: ws2 };
    expect((await verifyOAuthCallback(params({ code: "c", state }), "slack")).ok).toBe(false);
  });

  it("callback: same user but a different workspace is refused", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws2, provider: "notion" });
    signedIn.user = { id: alice, workspaceId: ws1 };
    expect((await verifyOAuthCallback(params({ code: "c", state }), "notion")).ok).toBe(false);
  });

  it("callback: not signed in redirects to login; no sources:write redirects with error=forbidden", async () => {
    const state = await createOAuthState({ userId: alice, workspaceId: ws1, provider: "github" });
    const anon = await verifyOAuthCallback(params({ code: "c", state }), "github");
    expect(anon.ok).toBe(false);
    if (!anon.ok) expect(location(anon.response).pathname).toBe("/login");

    signedIn.user = { id: alice, workspaceId: ws1 };
    signedIn.forbidden = true;
    const forbidden = await verifyOAuthCallback(params({ code: "c", state }), "github");
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(location(forbidden.response).searchParams.get("error")).toBe("forbidden");

    const begun = await beginOAuthConnect("github");
    expect(begun.ok).toBe(false);
  });

  it("callback: provider error and missing params map to the existing error codes", async () => {
    const denied = await verifyOAuthCallback(params({ error: "access_denied", state: "x" }), "linear");
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(location(denied.response).searchParams.get("error")).toBe("access_denied");
    const missing = await verifyOAuthCallback(params({ code: "c" }), "linear");
    if (!missing.ok) expect(location(missing.response).searchParams.get("error")).toBe("missing_params");
  });
});

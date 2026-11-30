/**
 * Gmail push (Pub/Sub): token verification of deliveries, message parsing, the users.watch lifecycle
 * (create, keep, renew, stop) and queueing hinted syncs.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("googleapis", async () => (await import("./google-test-harness")).googleapisMock());
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/lib/jobs/queue", () => ({
  enqueue: vi.fn(async () => ({ id: "job", deduped: false })),
  RescheduleJobError: class RescheduleJobError extends Error {
    delayMs: number;
    constructor(delayMs: number, message = "Rescheduled") {
      super(message);
      this.delayMs = delayMs;
    }
  },
}));
vi.mock("@/lib/jobs/source-sync", () => ({ enqueueSourceSync: vi.fn(async () => ({ id: "sync", deduped: false })) }));

import { enqueue } from "@/lib/jobs/queue";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { fakeDb, googleError, googleFakes, looseFn, resetFakes } from "./google-test-harness";
import {
  ensureGmailWatch,
  gmailPushConfig,
  GMAIL_WATCH_RENEW_BEFORE_MS,
  handleGmailWatchRenew,
  parseGmailPushMessage,
  queueGmailPushSync,
  readGmailHint,
  stopGmailWatch,
  verifyGmailPushWebhook,
  type GmailPushConfig,
} from "./gmail-push";

const SA = "push-invoker@corely-prod.iam.gserviceaccount.com";
const AUDIENCE = "https://corely.example.com/api/webhooks/gmail";
const config: GmailPushConfig = { topic: "projects/corely-prod/topics/gmail", serviceAccount: SA, audience: AUDIENCE };

let privateKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  jwks = createLocalJWKSet({ keys: [jwk] });
  otherKey = (await generateKeyPair("RS256")).privateKey;
});

async function token(claims: Record<string, unknown> = {}, opts: { key?: CryptoKey; iss?: string; aud?: string; exp?: string | number } = {}) {
  return new SignJWT({ email: SA, email_verified: true, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? "https://accounts.google.com")
    .setAudience(opts.aud ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign(opts.key ?? privateKey);
}

const env = { ...process.env };
beforeEach(() => {
  resetFakes();
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
});
afterEach(() => {
  process.env = { ...env };
});

describe("verifyGmailPushWebhook (Pub/Sub OIDC token)", () => {
  const verify = (auth: string | null) => verifyGmailPushWebhook(auth, { jwks, config });

  it("accepts a Google-signed token for this endpoint from the configured service account", async () => {
    expect(await verify(`Bearer ${await token()}`)).toBe(true);
    // Google also issues "accounts.google.com" without the scheme.
    expect(await verify(`Bearer ${await token({}, { iss: "accounts.google.com" })}`)).toBe(true);
  });

  it("refuses missing, malformed, foreign, expired or wrong-audience tokens", async () => {
    expect(await verify(null)).toBe(false);
    expect(await verify("Basic abc")).toBe(false);
    expect(await verify("Bearer not.a.jwt!")).toBe(false);
    expect(await verify(`Bearer ${await token({}, { key: otherKey })}`)).toBe(false);
    expect(await verify(`Bearer ${await token({}, { aud: "https://evil.example.com/hook" })}`)).toBe(false);
    expect(await verify(`Bearer ${await token({}, { iss: "https://evil.example.com" })}`)).toBe(false);
    expect(await verify(`Bearer ${await token({}, { exp: Math.floor(Date.now() / 1000) - 3600 })}`)).toBe(false);
  });

  it("refuses another service account or an unverified email", async () => {
    expect(await verify(`Bearer ${await token({ email: "someone-else@evil.iam.gserviceaccount.com" })}`)).toBe(false);
    expect(await verify(`Bearer ${await token({ email_verified: false })}`)).toBe(false);
    expect(await verify(`Bearer ${await token({ email: undefined })}`)).toBe(false);
  });

  it("refuses everything when push is not configured", async () => {
    expect(await verifyGmailPushWebhook(`Bearer ${await token()}`, { jwks, config: null })).toBe(false);
  });
});

describe("gmailPushConfig", () => {
  it("is off without the topic or the service account, or with a malformed topic", () => {
    delete process.env.GMAIL_PUBSUB_TOPIC;
    process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT = SA;
    expect(gmailPushConfig()).toBeNull();
    process.env.GMAIL_PUBSUB_TOPIC = "gmail";
    expect(gmailPushConfig()).toBeNull();
    process.env.GMAIL_PUBSUB_TOPIC = config.topic;
    delete process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT;
    expect(gmailPushConfig()).toBeNull();
  });

  it("uses the public endpoint as the audience unless overridden", () => {
    process.env.APP_URL = "https://corely.example.com";
    process.env.NEXT_PUBLIC_APP_URL = "https://corely.example.com";
    process.env.GMAIL_PUBSUB_TOPIC = config.topic;
    process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT = SA.toUpperCase();
    const c = gmailPushConfig();
    expect(c?.serviceAccount).toBe(SA);
    expect(c?.audience).toMatch(/^https:\/\/.+\/api\/webhooks\/gmail$/);
    process.env.GMAIL_PUBSUB_AUDIENCE = "custom-audience";
    expect(gmailPushConfig()?.audience).toBe("custom-audience");
  });
});

describe("parseGmailPushMessage", () => {
  const body = (data: unknown) => ({ message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId: "1" }, subscription: "s" });

  it("decodes { emailAddress, historyId }", () => {
    expect(parseGmailPushMessage(body({ emailAddress: "Ana@Acme.test", historyId: 9876543 }))).toEqual({ emailAddress: "ana@acme.test", historyId: "9876543" });
  });

  it("ignores anything else", () => {
    expect(parseGmailPushMessage(null)).toBeNull();
    expect(parseGmailPushMessage({ message: { data: "%%%" } })).toBeNull();
    expect(parseGmailPushMessage(body({ emailAddress: "nobody", historyId: "1" }))).toBeNull();
    expect(parseGmailPushMessage(body({ emailAddress: "a@b.test", historyId: "1; DROP" }))).toBeNull();
  });

  it("reads hints", () => {
    expect(readGmailHint({ provider: "gmail", historyId: "12" })).toEqual({ provider: "gmail", historyId: "12" });
    expect(readGmailHint({ provider: "gmail", historyId: "x" })).toBeNull();
    expect(readGmailHint({ provider: "google_drive" })).toBeNull();
  });
});

function configurePush() {
  process.env.APP_URL = "https://corely.example.com";
  process.env.NEXT_PUBLIC_APP_URL = "https://corely.example.com";
  process.env.GMAIL_PUBSUB_TOPIC = config.topic;
  process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT = SA;
}

function source(syncCursor: Record<string, unknown> = {}) {
  return { id: "src-1", workspaceId: "ws-1", type: "gmail", accessToken: "a", refreshToken: "r", config: {}, syncCursor };
}

describe("users.watch lifecycle", () => {
  const expiration = () => String(Date.now() + 7 * 86_400_000);

  it("does nothing when push is off", async () => {
    fakeDb.state.source = source();
    const watch = looseFn();
    expect(await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "ana@acme.test")).toBe("off");
    expect(watch).not.toHaveBeenCalled();
  });

  it("creates a watch on the topic (spam and trash excluded), stores it and queues its renewal", async () => {
    configurePush();
    fakeDb.state.source = source();
    const watch = looseFn(async () => ({ data: { historyId: "500", expiration: expiration() } }));
    const outcome = await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "Ana@Acme.test");
    expect(outcome).toBe("renewed");
    expect(watch).toHaveBeenCalledWith({ userId: "me", requestBody: { topicName: config.topic, labelFilterBehavior: "exclude", labelIds: ["SPAM", "TRASH"] } });
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ gmailWatch: { emailAddress: "ana@acme.test", topic: config.topic, historyId: "500" } });
    expect(enqueue).toHaveBeenCalledWith("google.gmail_watch_renew", { sourceId: "src-1" }, expect.objectContaining({ dedupeKey: "google.gmail_watch_renew:src-1" }));
  });

  it("keeps a fresh watch and renews one about to expire", async () => {
    configurePush();
    const watch = looseFn(async () => ({ data: { historyId: "600", expiration: expiration() } }));
    const fresh = { emailAddress: "ana@acme.test", topic: config.topic, expiration: Date.now() + 3 * 86_400_000, renewedAt: "x" };
    fakeDb.state.source = source({ gmailWatch: fresh });
    expect(await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "ana@acme.test")).toBe("active");
    expect(watch).not.toHaveBeenCalled();

    fakeDb.state.source = source({ gmailWatch: { ...fresh, expiration: Date.now() + GMAIL_WATCH_RENEW_BEFORE_MS / 2 } });
    expect(await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "ana@acme.test")).toBe("renewed");
    // A different topic (moved project) is replaced too.
    fakeDb.state.source = source({ gmailWatch: { ...fresh, topic: "projects/old/topics/gmail" } });
    expect(await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "ana@acme.test")).toBe("renewed");
  });

  it("a failed watch (topic missing, no publish rights) records the reason and never throws", async () => {
    configurePush();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeDb.state.source = source();
    const watch = looseFn(async () => {
      throw googleError(403, "forbidden", "User not authorized to perform this action.");
    });
    expect(await ensureGmailWatch({ users: { watch } } as never, { id: "src-1", workspaceId: "ws-1" }, "ana@acme.test")).toBe("failed");
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).gmailWatchError).toMatch(/403/);
  });

  it("the renewal job renews and reschedules itself, and ends for deleted sources or when push is off", async () => {
    configurePush();
    const watch = looseFn(async () => ({ data: { historyId: "700", expiration: expiration() } }));
    googleFakes.gmail = { users: { watch } };
    fakeDb.state.source = source({ gmailWatch: { emailAddress: "ana@acme.test", topic: config.topic, expiration: Date.now() + 1000, renewedAt: "x" } });
    await expect(handleGmailWatchRenew({ sourceId: "src-1" })).rejects.toMatchObject({ delayMs: expect.any(Number) });
    expect(watch).toHaveBeenCalledTimes(1);

    fakeDb.state.source = null;
    await expect(handleGmailWatchRenew({ sourceId: "src-1" })).resolves.toBeUndefined();
    delete process.env.GMAIL_PUBSUB_TOPIC;
    await expect(handleGmailWatchRenew({ sourceId: "src-1" })).resolves.toBeUndefined();
  });

  it("stopGmailWatch calls users.stop, but not while another source watches the same mailbox", async () => {
    const stop = looseFn(async () => ({}));
    googleFakes.gmail = { users: { stop } };
    const count = vi.fn(async () => 0);
    (fakeDb.prisma.source as unknown as { count: typeof count }).count = count;
    const s = source({ gmailWatch: { emailAddress: "ana@acme.test", topic: config.topic, expiration: Date.now() + 1000, renewedAt: "x" } });

    expect(await stopGmailWatch(s as never)).toBe("stopped");
    expect(stop).toHaveBeenCalledWith({ userId: "me" });

    count.mockResolvedValueOnce(1);
    expect(await stopGmailWatch(s as never)).toBe("shared");
    expect(stop).toHaveBeenCalledTimes(1);

    expect(await stopGmailWatch(source() as never)).toBe("no_watch");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stop.mockRejectedValue(googleError(400, "invalidArgument"));
    expect(await stopGmailWatch(s as never)).toBe("failed");
  });
});

describe("queueGmailPushSync", () => {
  it("queues a debounced, hinted webhook sync for every source watching the mailbox", async () => {
    const findMany = vi.fn(async () => [
      { id: "s1", workspaceId: "w1" },
      { id: "s2", workspaceId: "w2" },
    ]);
    (fakeDb.prisma.source as unknown as { findMany: typeof findMany }).findMany = findMany;
    expect(await queueGmailPushSync({ emailAddress: "ana@acme.test", historyId: "42" })).toBe(2);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { type: "gmail", syncCursor: { path: ["gmailWatch", "emailAddress"], equals: "ana@acme.test" } } })
    );
    expect(enqueueSourceSync).toHaveBeenCalledWith({ id: "s1", workspaceId: "w1" }, "webhook", expect.objectContaining({ hint: { provider: "gmail", historyId: "42" }, runAt: expect.any(Date) }));
    expect(enqueueSourceSync).toHaveBeenCalledTimes(2);
  });
});

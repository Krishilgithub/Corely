import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("googleapis", async () => (await import("./google-test-harness")).googleapisMock());
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/modules/sources/pipeline", () => ({
  upsertDocument: vi.fn(async () => ({ documentId: "d", status: "added" })),
  deleteDocuments: vi.fn(async (i: { externalIds: string[] }) => i.externalIds.length),
  purgeUnseen: vi.fn(async () => 0),
}));

import { deleteDocuments, purgeUnseen, upsertDocument } from "@/modules/sources/pipeline";
import { fakeDb, googleError, googleFakes, invalidGrantError, looseFn, resetFakes } from "./google-test-harness";
import { filterOf, lookbackDaysOf, syncGmail, threadQuery } from "./gmail";

const ctx = { runId: "run-1", trigger: "schedule" as const };
const upsert = vi.mocked(upsertDocument);
const del = vi.mocked(deleteDocuments);
const purge = vi.mocked(purgeUnseen);
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const now = Date.now();

function source(overrides: Record<string, unknown> = {}) {
  return { id: "src-g", workspaceId: "ws", type: "gmail", accessToken: "a", refreshToken: "r", config: { email: "me@acme.test" }, syncCursor: {}, ...overrides };
}

function message(id: string, threadId: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    threadId,
    labelIds: ["INBOX"],
    internalDate: String(now - 86_400_000),
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "Subject", value: `Subject ${threadId}` },
        { name: "From", value: "alice@acme.test" },
        { name: "To", value: "me@acme.test" },
      ],
      parts: [
        { partId: "0", mimeType: "text/plain", body: { data: b64(`Body of ${id}, with enough words to index.`) } },
        { partId: "1", mimeType: "text/csv", filename: "numbers.csv", body: { attachmentId: `att-${id}`, size: 40 } },
        { partId: "2", mimeType: "image/png", filename: "logo.png", body: { attachmentId: "img", size: 10 } },
      ],
    },
    ...extra,
  };
}

function fakeGmail() {
  const gmail = {
    users: {
      getProfile: looseFn(async () => ({ data: { emailAddress: "Me@Acme.test", historyId: "900" } })),
      threads: {
        list: looseFn(async () => ({ data: { threads: [] } })),
        get: looseFn(async ({ id }: { id: string }) => ({ data: { id, messages: [message(`${id}-m1`, id)] } })),
      },
      history: { list: looseFn() },
      messages: { attachments: { get: looseFn(async () => ({ data: { data: b64("region,revenue\nEMEA,120000") } })) } },
    },
  };
  googleFakes.gmail = gmail;
  return gmail;
}

beforeEach(() => {
  resetFakes();
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  delete process.env.GMAIL_LOOKBACK_DAYS;
});

describe("config", () => {
  it("lookback defaults to 180 days and is configurable", () => {
    expect(lookbackDaysOf({})).toBe(180);
    expect(lookbackDaysOf({ lookbackDays: 30 })).toBe(30);
    process.env.GMAIL_LOOKBACK_DAYS = "365";
    expect(lookbackDaysOf({})).toBe(365);
  });

  it("drops time terms from a stored query (the lookback sets the window)", () => {
    expect(filterOf({ query: "newer_than:180d -category:promotions -category:social" })).toBe("-category:promotions -category:social");
    expect(filterOf({ query: "label:customers after:2020/01/01" })).toBe("label:customers");
    expect(threadQuery(90, filterOf({}))).toBe("newer_than:90d -category:promotions -category:social");
  });
});

describe("syncGmail: full sync", () => {
  it("lists every page (no 100-thread cap), indexes threads + attachments as private, purges, stores historyId", async () => {
    fakeDb.state.source = source();
    const gmail = fakeGmail();
    const page1 = Array.from({ length: 120 }, (_, i) => ({ id: `t${i}` }));
    gmail.users.threads.list
      .mockResolvedValueOnce({ data: { threads: page1, nextPageToken: "p2" } })
      .mockResolvedValueOnce({ data: { threads: [{ id: "t120" }] } });

    await syncGmail("src-g", ctx);

    expect(gmail.users.threads.list.mock.calls[0][0]).toMatchObject({ q: "newer_than:180d -category:promotions -category:social" });
    const ids = upsert.mock.calls.map(c => c[0].externalId);
    expect(ids.filter(id => !id.includes("/att/"))).toHaveLength(121);
    expect(ids).toContain("t5/att/t5-m1/1"); // the CSV; the PNG is ignored
    expect(ids.some(id => id.endsWith("/2"))).toBe(false);

    const thread = upsert.mock.calls.find(c => c[0].externalId === "t5")![0];
    expect(thread.access).toEqual({ mode: "restricted", principals: [{ type: "email", id: "me@acme.test" }] });
    expect(thread.sourceUpdatedAt).toEqual(new Date(now - 86_400_000));
    expect(thread.url).toContain("authuser=me%40acme.test");
    expect(thread.content).toContain("Attachments: numbers.csv, logo.png");
    const att = upsert.mock.calls.find(c => c[0].externalId === "t5/att/t5-m1/1")![0];
    expect(att.content).toContain("EMEA,120000");
    expect(att.access).toEqual(thread.access);

    expect(purge).toHaveBeenCalledWith({ runId: "run-1", sourceId: "src-g" });
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ historyId: "900", lookbackDays: 180 });
  });

  it("skips attachments over the size limit with a reason", async () => {
    fakeDb.state.source = source();
    const gmail = fakeGmail();
    gmail.users.threads.list.mockResolvedValue({ data: { threads: [{ id: "big" }] } });
    const m = message("big-m1", "big");
    m.payload.parts[1] = { partId: "1", mimeType: "application/pdf", filename: "huge.pdf", body: { attachmentId: "x", size: 50 * 1024 * 1024 } };
    gmail.users.threads.get.mockResolvedValue({ data: { id: "big", messages: [m] } });
    const result = await syncGmail("src-g", ctx);
    expect(gmail.users.messages.attachments.get).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: expect.stringMatching(/1 attachment larger than 10 MB/) });
  });

  it("ends with a clear Reconnect Google error when the grant is revoked", async () => {
    fakeDb.state.source = source();
    fakeGmail();
    googleFakes.authError = invalidGrantError();
    await expect(syncGmail("src-g", ctx)).rejects.toThrow(/^Reconnect Google: .*Gmail/);
  });
});

describe("syncGmail: incremental (history.list)", () => {
  const cursor = () => ({ historyId: "500", lookbackDays: 180, filter: "-category:promotions -category:social", fullSyncedAt: new Date().toISOString() });

  it("re-reads touched threads across history pages and removes deleted and trashed ones with their attachments", async () => {
    fakeDb.state.source = source({ syncCursor: cursor() });
    fakeDb.state.docs.set("dead", { externalId: "dead" });
    fakeDb.state.docs.set("dead/att/m/1", { externalId: "dead/att/m/1" });
    fakeDb.state.docs.set("trash", { externalId: "trash" });
    const gmail = fakeGmail();
    gmail.users.history.list
      .mockResolvedValueOnce({ data: { historyId: "600", nextPageToken: "h2", history: [{ messagesAdded: [{ message: { id: "x", threadId: "new" } }] }] } })
      .mockResolvedValueOnce({
        data: {
          historyId: "610",
          history: [
            { messagesDeleted: [{ message: { id: "y", threadId: "dead" } }] },
            { labelsAdded: [{ message: { id: "z", threadId: "trash" } }] },
          ],
        },
      });
    gmail.users.threads.get.mockImplementation(async ({ id }: { id: string }) => {
      if (id === "dead") throw googleError(404, "notFound");
      if (id === "trash") return { data: { id, messages: [message("z", "trash", { labelIds: ["TRASH"] })] } };
      return { data: { id, messages: [message(`${id}-m1`, id)] } };
    });

    await syncGmail("src-g", ctx);

    expect(gmail.users.history.list.mock.calls[0][0]).toMatchObject({ startHistoryId: "500" });
    expect(gmail.users.history.list.mock.calls[1][0]).toMatchObject({ pageToken: "h2" });
    expect(upsert.mock.calls.map(c => c[0].externalId)).toContain("new");
    expect(del.mock.calls[0][0].externalIds.sort()).toEqual(["dead", "dead/att/m/1", "trash"]);
    expect(purge).not.toHaveBeenCalled();
    expect(gmail.users.threads.list).not.toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ historyId: "610" });
  });

  it("falls back to a full resync when the historyId is too old (404)", async () => {
    fakeDb.state.source = source({ syncCursor: cursor() });
    const gmail = fakeGmail();
    gmail.users.history.list.mockRejectedValue(googleError(404, "notFound", "Requested entity was not found."));
    gmail.users.threads.list.mockResolvedValue({ data: { threads: [{ id: "t1" }] } });

    await syncGmail("src-g", ctx);

    expect(gmail.users.threads.list).toHaveBeenCalled();
    expect(purge).toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ historyId: "900" });
  });

  it("runs a full sync when the lookback changed", async () => {
    fakeDb.state.source = source({ config: { email: "me@acme.test", lookbackDays: 30 }, syncCursor: cursor() });
    const gmail = fakeGmail();
    await syncGmail("src-g", ctx);
    expect(gmail.users.history.list).not.toHaveBeenCalled();
    expect(gmail.users.threads.list.mock.calls[0][0]).toMatchObject({ q: expect.stringContaining("newer_than:30d") });
  });

  it("reuses a stored attachment instead of downloading it again", async () => {
    fakeDb.state.source = source({ syncCursor: cursor() });
    fakeDb.state.docs.set("t1/att/t1-m1/1", { externalId: "t1/att/t1-m1/1", rawContent: "stored csv", indexStatus: "indexed" });
    const gmail = fakeGmail();
    gmail.users.history.list.mockResolvedValue({ data: { historyId: "601", history: [{ messagesAdded: [{ message: { threadId: "t1" } }] }] } });
    await syncGmail("src-g", ctx);
    expect(gmail.users.messages.attachments.get).not.toHaveBeenCalled();
    expect(upsert.mock.calls.find(c => c[0].externalId === "t1/att/t1-m1/1")![0].content).toBe("stored csv");
  });
});

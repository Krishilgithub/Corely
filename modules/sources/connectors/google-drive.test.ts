import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("googleapis", async () => (await import("./google-test-harness")).googleapisMock());
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/modules/sources/pipeline", () => ({
  upsertDocument: vi.fn(async () => ({ documentId: "d", status: "added" })),
  deleteDocuments: vi.fn(async (i: { externalIds: string[] }) => i.externalIds.length),
  purgeUnseen: vi.fn(async () => 0),
}));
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

import { deleteDocuments, purgeUnseen, upsertDocument } from "@/modules/sources/pipeline";
import { enqueue } from "@/lib/jobs/queue";
import { fakeDb, googleError, googleFakes, invalidGrantError, looseFn, resetFakes } from "./google-test-harness";
import {
  CHANNEL_RENEW_BEFORE_MS,
  driveAccess,
  driveFormat,
  folderRootsOf,
  handleDriveWatchRenew,
  runDriveSync,
  syncGoogleDrive,
  type DriveListing,
} from "./google-drive";

const ctx = { runId: "run-1", trigger: "schedule" as const };
const upsert = vi.mocked(upsertDocument);
const del = vi.mocked(deleteDocuments);
const purge = vi.mocked(purgeUnseen);

function source(overrides: Record<string, unknown> = {}) {
  return {
    id: "src-1",
    workspaceId: "ws-1",
    type: "google_drive",
    accessToken: "a",
    refreshToken: "r",
    config: { email: "owner@acme.test" },
    syncCursor: {},
    ...overrides,
  };
}

const file = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `${id}.txt`,
  mimeType: "text/plain",
  modifiedTime: "2026-01-02T03:04:05.000Z",
  webViewLink: `https://drive.google.com/file/d/${id}`,
  size: "100",
  parents: ["root"],
  owners: [{ emailAddress: "Owner@Acme.test" }],
  permissions: [{ type: "user", emailAddress: "bob@acme.test", role: "reader" }],
  ...extra,
});

/** A fake drive_v3.Drive; override pieces per test. */
function fakeDrive(overrides: Record<string, unknown> = {}) {
  const drive = {
    about: { get: looseFn(async () => ({ data: { user: { emailAddress: "owner@acme.test" } } })) },
    changes: {
      getStartPageToken: looseFn(async () => ({ data: { startPageToken: "start-100" } })),
      list: looseFn(),
      watch: looseFn(async () => ({ data: { resourceId: "res-1", expiration: String(Date.now() + 7 * 86_400_000) } })),
    },
    channels: { stop: looseFn(async () => ({})) },
    drives: { list: looseFn(async () => ({ data: { drives: [] } })) },
    files: {
      list: looseFn(async () => ({ data: { files: [] } })),
      get: looseFn(async (params: { fileId: string; alt?: string }) => {
        if (params.alt === "media") return { data: Buffer.from(`Contents of ${params.fileId}, long enough to index.`) };
        return { data: file(params.fileId) };
      }),
      export: looseFn(async () => ({ data: Buffer.from("Exported Google Doc text body.") })),
    },
    permissions: { list: looseFn(async () => ({ data: { permissions: [] } })) },
    ...overrides,
  };
  googleFakes.drive = drive;
  return drive;
}

beforeEach(() => {
  resetFakes();
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_PUSH = "false";
});
afterEach(() => {
  delete process.env.GOOGLE_DRIVE_PUSH;
});

describe("driveAccess (CON-02)", () => {
  it("anyone / anyone-with-link makes the document public", () => {
    expect(driveAccess({ permissions: [{ type: "anyone", allowFileDiscovery: false }] })).toEqual({ mode: "public" });
  });

  it("maps users, groups and domains, adds owners and the connected account, skips deleted ones", () => {
    const access = driveAccess({
      permissions: [
        { type: "user", emailAddress: "Bob@Acme.test" },
        { type: "group", emailAddress: "Eng@Acme.test" },
        { type: "domain", domain: "Acme.test" },
        { type: "user", emailAddress: "gone@acme.test", deleted: true },
      ],
      ownerEmails: ["owner@acme.test"],
      connectedEmail: "me@acme.test",
    });
    expect(access.mode).toBe("restricted");
    expect(access.principals).toEqual(
      expect.arrayContaining([
        { type: "email", id: "bob@acme.test" },
        { type: "external_group", provider: "google", id: "eng@acme.test" },
        { type: "domain", id: "acme.test" },
        { type: "email", id: "owner@acme.test" },
        { type: "email", id: "me@acme.test" },
      ])
    );
    expect(access.principals).not.toContainEqual({ type: "email", id: "gone@acme.test" });
  });

  it("falls back to owners + connected account when permissions are unreadable", () => {
    expect(driveAccess({ permissions: null, ownerEmails: ["o@x.test"], connectedEmail: "me@x.test" })).toEqual({
      mode: "restricted",
      principals: [
        { type: "email", id: "o@x.test" },
        { type: "email", id: "me@x.test" },
      ],
    });
  });
});

describe("driveFormat and folder config", () => {
  it("knows Google-native, Office, PDF and text formats", () => {
    expect(driveFormat({ mimeType: "application/vnd.google-apps.presentation" })).toMatchObject({ fileType: "google_slides", exportMime: "text/plain" });
    expect(driveFormat({ mimeType: "application/vnd.google-apps.spreadsheet" })?.exportMime).toMatch(/spreadsheetml/);
    expect(driveFormat({ mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })?.fileType).toBe("pptx");
    expect(driveFormat({ mimeType: "text/markdown", name: "a.md" })?.fileType).toBe("markdown");
    expect(driveFormat({ mimeType: "application/vnd.google-apps.form" })).toBeNull();
    expect(driveFormat({ mimeType: "image/png", name: "x.png" })).toBeNull();
  });

  it("reads folderIds/folderNames and the legacy folderId", () => {
    expect(folderRootsOf({ folderIds: ["a", "b"], folderNames: ["A", "B"] })).toEqual([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    expect(folderRootsOf({ folderId: "x", folderName: "X" })).toEqual([{ id: "x", name: "X" }]);
    expect(folderRootsOf({})).toEqual([]);
  });
});

describe("syncGoogleDrive: full sync", () => {
  it("lists My Drive and every Shared Drive (all pages), indexes with access, purges and stores the start token", async () => {
    fakeDb.state.source = source();
    const drive = fakeDrive();
    drive.drives.list.mockResolvedValue({ data: { drives: [{ id: "sd-1", name: "Eng" }] } });
    drive.files.list.mockImplementation(async (params: { corpora?: string; pageToken?: string }) => {
      if (params.corpora === "user" && !params.pageToken) return { data: { files: [file("f1")], nextPageToken: "p2" } };
      if (params.corpora === "user") return { data: { files: [file("f2", { mimeType: "application/vnd.google-apps.document", size: undefined })] } };
      return { data: { files: [file("f3", { driveId: "sd-1", permissions: undefined })] } };
    });
    drive.permissions.list.mockResolvedValue({ data: { permissions: [{ type: "domain", domain: "acme.test" }] } });

    const result = await syncGoogleDrive("src-1", ctx);

    expect(result).toEqual({});
    const params = drive.files.list.mock.calls.map(c => c[0] as Record<string, unknown>);
    expect(params.every(p => p.supportsAllDrives === true && p.includeItemsFromAllDrives === true)).toBe(true);
    expect(params.some(p => p.corpora === "drive" && p.driveId === "sd-1")).toBe(true);

    expect(upsert.mock.calls.map(c => c[0].externalId).sort()).toEqual(["f1", "f2", "f3"]);
    const f1 = upsert.mock.calls.find(c => c[0].externalId === "f1")![0];
    expect(f1.sourceUpdatedAt).toEqual(new Date("2026-01-02T03:04:05.000Z"));
    expect(f1.runId).toBe("run-1");
    expect(f1.access?.principals).toContainEqual({ type: "email", id: "bob@acme.test" });
    // Shared Drive files carry no permissions in files.list: they come from permissions.list.
    const f3 = upsert.mock.calls.find(c => c[0].externalId === "f3")![0];
    expect(f3.access?.principals).toContainEqual({ type: "domain", id: "acme.test" });
    expect(drive.files.export).toHaveBeenCalledWith(expect.objectContaining({ fileId: "f2", mimeType: "text/plain" }), expect.anything());

    expect(purge).toHaveBeenCalledWith({ runId: "run-1", sourceId: "src-1" });
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ pageToken: "start-100", scopeKey: "all" });
  });

  it("does not purge when Google reports an incomplete listing", async () => {
    fakeDb.state.source = source();
    const drive = fakeDrive();
    drive.files.list.mockResolvedValue({ data: { files: [file("f1")], incompleteSearch: true } });
    await syncGoogleDrive("src-1", ctx);
    expect(purge).not.toHaveBeenCalled();
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).fullSyncedAt).toBeUndefined();
  });

  it("skips files over the size limit with a reason, and never downloads them", async () => {
    fakeDb.state.source = source();
    const drive = fakeDrive();
    drive.files.list.mockResolvedValue({ data: { files: [file("big", { mimeType: "application/pdf", name: "big.pdf", size: String(200 * 1024 * 1024) })] } });
    const result = await syncGoogleDrive("src-1", ctx);
    expect(upsert).not.toHaveBeenCalled();
    expect(drive.files.get).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: expect.stringMatching(/skipped 1 larger than the 25 MB limit/) });
  });

  it("walks chosen folders page by page, including subfolders", async () => {
    fakeDb.state.source = source({ config: { email: "owner@acme.test", folderIds: ["root-a"], folderNames: ["Projects"] } });
    const drive = fakeDrive();
    drive.files.list.mockImplementation(async (params: { q: string; pageToken?: string }) => {
      if (params.q.startsWith("'root-a'") && !params.pageToken)
        return { data: { files: [{ id: "sub", mimeType: "application/vnd.google-apps.folder" }], nextPageToken: "n" } };
      if (params.q.startsWith("'root-a'")) return { data: { files: [file("a1", { parents: ["root-a"] })] } };
      if (params.q.startsWith("'sub'")) return { data: { files: [file("s1", { parents: ["sub"] })] } };
      return { data: { files: [] } };
    });
    await syncGoogleDrive("src-1", ctx);
    expect(upsert.mock.calls.map(c => c[0].externalId).sort()).toEqual(["a1", "s1"]);
    const s1 = upsert.mock.calls.find(c => c[0].externalId === "s1")![0];
    expect((s1.metadata as { scopes: unknown[] }).scopes).toContainEqual({ type: "folder", id: "root-a", name: "Projects" });
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ scopeKey: "root-a" });
  });

  it("ends with a clear Reconnect Google error when the refresh token is revoked", async () => {
    fakeDb.state.source = source();
    fakeDrive();
    googleFakes.authError = invalidGrantError();
    await expect(syncGoogleDrive("src-1", ctx)).rejects.toThrow(/^Reconnect Google: .*Google Drive/);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("syncGoogleDrive: large first sync continues in follow-up runs (budget)", () => {
  /** A budget that runs out once `files` files have started (each file starts with a document lookup). */
  function budgetAfter(files: number) {
    let started = 0;
    const lookup = fakeDb.prisma.document.findUnique;
    const original = lookup.getMockImplementation()!;
    lookup.mockImplementation(async (args: Parameters<typeof original>[0]) => {
      started++;
      return original(args);
    });
    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, "now").mockImplementation(() => (started >= files ? realNow() + 10 * 60_000 : realNow()));
    return () => {
      spy.mockRestore();
      lookup.mockImplementation(original);
    };
  }

  it("stops at the budget, saves its position, queues a continuation; the next run resumes and purges from the first run's start", async () => {
    fakeDb.state.source = source();
    fakeDb.state.runs.set("run-1", new Date("2026-11-30T10:00:00Z"));
    fakeDb.state.runs.set("run-2", new Date("2026-11-30T10:05:00Z"));
    // Seen in run 1 (kept), never seen (purged).
    fakeDb.state.docs.set("old-seen", { externalId: "old-seen", lastSeenAt: new Date("2026-11-30T10:00:00Z") });
    fakeDb.state.docs.set("gone", { externalId: "gone", lastSeenAt: new Date("2026-11-01T00:00:00Z") });
    const drive = fakeDrive();
    drive.drives.list.mockResolvedValue({ data: { drives: [{ id: "sd-1", name: "Eng" }] } });
    drive.files.list.mockImplementation(async (params: { corpora?: string; pageToken?: string }) => {
      if (params.corpora === "user" && !params.pageToken) return { data: { files: [file("f1"), file("f2")], nextPageToken: "p2" } };
      if (params.corpora === "user") return { data: { files: [file("f3"), file("f4")] } };
      return { data: { files: [file("f5", { driveId: "sd-1" })] } };
    });
    const continueLater = vi.fn(async () => {});

    // Run 1: the budget runs out after three files (inside the second page).
    const restore = budgetAfter(3);
    const first = await runDriveSync("src-1", ctx, { continueLater });
    restore();
    expect(first).toMatchObject({ status: "partial", error: expect.stringMatching(/continues automatically/) });
    expect(continueLater).toHaveBeenCalledWith(expect.objectContaining({ id: "src-1", workspaceId: "ws-1" }));
    expect(purge).not.toHaveBeenCalled();
    const saved = (fakeDb.state.source!.syncCursor as { fullListing: DriveListing; pageToken?: string }).fullListing;
    expect(saved).toMatchObject({ scopeKey: "all", startToken: "start-100", stage: 0, pageToken: "p2", sharedDriveIds: ["sd-1"], runs: 1 });
    expect(saved.startedAt).toBe("2026-11-30T10:00:00.000Z");
    // No incremental token yet: the listing isn't finished.
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).pageToken).toBeUndefined();

    // Run 2 (the continuation): re-reads the interrupted page, finishes the Shared Drive, purges.
    upsert.mockClear();
    drive.changes.getStartPageToken.mockClear();
    const second = await runDriveSync("src-1", { ...ctx, runId: "run-2" }, { continueLater });
    expect(second).toEqual({});
    expect(drive.changes.getStartPageToken).not.toHaveBeenCalled();
    expect(upsert.mock.calls.map(c => c[0].externalId).sort()).toEqual(["f3", "f4", "f5"]);
    expect(drive.files.list.mock.calls.filter(c => (c[0] as { pageToken?: string }).pageToken === undefined && (c[0] as { corpora?: string }).corpora === "user")).toHaveLength(1);
    expect(purge).not.toHaveBeenCalled();
    expect(del).toHaveBeenCalledWith({ runId: "run-2", sourceId: "src-1", externalIds: ["gone"] });
    const cursor = fakeDb.state.source!.syncCursor as Record<string, unknown>;
    expect(cursor).toMatchObject({ pageToken: "start-100", scopeKey: "all" });
    expect(cursor.fullListing).toBeUndefined();
    expect(cursor.fullSyncedAt).toBeTypeOf("string");
    expect(continueLater).toHaveBeenCalledTimes(1);
  });

  it("resumes a folder walk where it stopped, without listing finished folders again", async () => {
    fakeDb.state.source = source({ config: { email: "owner@acme.test", folderIds: ["root-a"], folderNames: ["Projects"] } });
    fakeDb.state.runs.set("run-1", new Date("2026-11-30T10:00:00Z"));
    const drive = fakeDrive();
    drive.files.list.mockImplementation(async (params: { q: string }) => {
      if (params.q.startsWith("'root-a'")) return { data: { files: [{ id: "sub", mimeType: "application/vnd.google-apps.folder" }, file("a1")] } };
      if (params.q.startsWith("'sub'")) return { data: { files: [file("s1"), file("s2")] } };
      return { data: { files: [] } };
    });
    const restore = budgetAfter(2);
    const first = await runDriveSync("src-1", ctx, { continueLater: async () => {} });
    restore();
    expect(first.status).toBe("partial");
    const saved = (fakeDb.state.source!.syncCursor as { fullListing: DriveListing }).fullListing;
    expect(saved.visited).toEqual(["root-a"]);
    expect(saved.queue).toEqual([["sub", "root-a"]]);

    drive.files.list.mockClear();
    upsert.mockClear();
    await runDriveSync("src-1", { ...ctx, runId: "run-2" }, { continueLater: async () => {} });
    expect(drive.files.list.mock.calls.map(c => (c[0] as { q: string }).q.split(" ")[0])).toEqual(["'sub'"]);
    expect(upsert.mock.calls.map(c => c[0].externalId).sort()).toEqual(["s1", "s2"]);
    expect((upsert.mock.calls[0][0].metadata as { scopes: unknown[] }).scopes).toContainEqual({ type: "folder", id: "root-a", name: "Projects" });
  });

  it("drops a saved listing when the folder scope changed, and starts over", async () => {
    const stale: DriveListing = { scopeKey: "old-folder", startToken: "t0", startedAt: null, complete: true, stage: 0, runs: 1 };
    fakeDb.state.source = source({ syncCursor: { fullListing: stale } });
    const drive = fakeDrive();
    drive.files.list.mockResolvedValue({ data: { files: [file("f1")] } });
    await runDriveSync("src-1", ctx, { continueLater: async () => {} });
    expect(drive.changes.getStartPageToken).toHaveBeenCalled();
    expect(purge).toHaveBeenCalledWith({ runId: "run-1", sourceId: "src-1" });
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).fullListing).toBeUndefined();
  });

  it("keeps the position when a run fails part-way, so the retry doesn't start over", async () => {
    fakeDb.state.source = source();
    const drive = fakeDrive();
    drive.files.list.mockImplementation(async (params: { pageToken?: string }) => {
      if (!params.pageToken) return { data: { files: [file("f1")], nextPageToken: "p2" } };
      throw Object.assign(new Error("backend"), { status: 500, response: { status: 500, data: {} } });
    });
    await expect(runDriveSync("src-1", ctx, { continueLater: async () => {} })).rejects.toThrow();
    expect((fakeDb.state.source!.syncCursor as { fullListing: DriveListing }).fullListing).toMatchObject({ pageToken: "p2", stage: 0 });
  });
});

describe("syncGoogleDrive: incremental (Changes API)", () => {
  const recent = () => ({ pageToken: "tok-1", scopeKey: "all", fullSyncedAt: new Date().toISOString() });

  it("pages through changes, deletes removed/trashed files, re-indexes changed ones and stores newStartPageToken", async () => {
    fakeDb.state.source = source({ syncCursor: recent() });
    const drive = fakeDrive();
    drive.changes.list
      .mockResolvedValueOnce({
        data: {
          nextPageToken: "tok-2",
          changes: [
            { changeType: "file", fileId: "gone", removed: true },
            { changeType: "file", fileId: "trashed", file: file("trashed", { trashed: true }) },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          newStartPageToken: "tok-3",
          changes: [
            { changeType: "file", fileId: "edited", file: file("edited") },
            { changeType: "file", fileId: "photo", file: file("photo", { mimeType: "image/png", name: "p.png" }) },
          ],
        },
      });

    await syncGoogleDrive("src-1", ctx);

    expect(drive.changes.list).toHaveBeenCalledTimes(2);
    expect(drive.changes.list.mock.calls[1][0]).toMatchObject({ pageToken: "tok-2", supportsAllDrives: true, includeItemsFromAllDrives: true });
    expect(upsert.mock.calls.map(c => c[0].externalId)).toEqual(["edited"]);
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0][0].externalIds.sort()).toEqual(["gone", "photo", "trashed"]);
    expect(purge).not.toHaveBeenCalled();
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ pageToken: "tok-3" });
  });

  it("reuses stored text when modifiedTime is unchanged (permission-only change: no download)", async () => {
    fakeDb.state.source = source({ syncCursor: recent() });
    fakeDb.state.docs.set("same", {
      externalId: "same",
      rawContent: "Stored text of the file.",
      sourceUpdatedAt: new Date("2026-01-02T03:04:05.000Z"),
      indexStatus: "indexed",
    });
    const drive = fakeDrive();
    drive.changes.list.mockResolvedValue({
      data: { newStartPageToken: "tok-2", changes: [{ changeType: "file", fileId: "same", file: file("same", { permissions: [{ type: "anyone" }] }) }] },
    });
    await syncGoogleDrive("src-1", ctx);
    expect(drive.files.get).not.toHaveBeenCalled();
    expect(upsert.mock.calls[0][0]).toMatchObject({ externalId: "same", content: "Stored text of the file.", access: { mode: "public" } });
  });

  it("falls back to a full sync when the page token is rejected", async () => {
    fakeDb.state.source = source({ syncCursor: recent() });
    const drive = fakeDrive();
    drive.changes.list.mockRejectedValue(googleError(404, "notFound"));
    drive.files.list.mockResolvedValue({ data: { files: [file("f1")] } });
    await syncGoogleDrive("src-1", ctx);
    expect(purge).toHaveBeenCalled();
    expect(upsert.mock.calls.map(c => c[0].externalId)).toEqual(["f1"]);
  });

  it("runs a full sync when the folder scope changed", async () => {
    fakeDb.state.source = source({ config: { email: "o@acme.test", folderIds: ["new"] }, syncCursor: recent() });
    const drive = fakeDrive();
    await syncGoogleDrive("src-1", ctx);
    expect(drive.changes.list).not.toHaveBeenCalled();
    expect(purge).toHaveBeenCalled();
  });

  it("with chosen folders, deletes files that moved out of scope", async () => {
    fakeDb.state.source = source({
      config: { email: "o@acme.test", folderIds: ["root-a"] },
      syncCursor: { ...recent(), scopeKey: "root-a" },
    });
    const drive = fakeDrive();
    drive.changes.list.mockResolvedValue({
      data: {
        newStartPageToken: "t2",
        changes: [
          { changeType: "file", fileId: "inside", file: file("inside", { parents: ["child"] }) },
          { changeType: "file", fileId: "outside", file: file("outside", { parents: ["elsewhere"] }) },
        ],
      },
    });
    drive.files.get.mockImplementation(async (params: { fileId: string; alt?: string }) => {
      if (params.alt === "media") return { data: Buffer.from("Some inside text that is long enough.") };
      if (params.fileId === "child") return { data: { id: "child", parents: ["root-a"] } };
      return { data: { id: params.fileId, parents: [] } };
    });
    await syncGoogleDrive("src-1", ctx);
    expect(upsert.mock.calls.map(c => c[0].externalId)).toEqual(["inside"]);
    expect(del.mock.calls[0][0].externalIds).toEqual(["outside"]);
  });

  it("keeps the previous copy and retries next run when a download fails", async () => {
    fakeDb.state.source = source({ syncCursor: recent() });
    fakeDb.state.docs.set("flaky", { externalId: "flaky", rawContent: "Old copy", sourceUpdatedAt: new Date("2025-01-01"), indexStatus: "indexed" });
    const drive = fakeDrive();
    drive.changes.list.mockResolvedValue({ data: { newStartPageToken: "t2", changes: [{ changeType: "file", fileId: "flaky", file: file("flaky") }] } });
    drive.files.get.mockRejectedValue(googleError(403, "downloadQuotaExceeded"));
    const result = await syncGoogleDrive("src-1", ctx);
    expect(result).toMatchObject({ status: "partial" });
    expect(upsert.mock.calls[0][0]).toMatchObject({ externalId: "flaky", content: "Old copy" });
    expect(fakeDb.state.source!.syncCursor).toMatchObject({ retry: ["flaky"] });
  });
});

describe("push channel (changes.watch)", () => {
  it("creates a channel with a random per-source token and queues its renewal", async () => {
    delete process.env.GOOGLE_DRIVE_PUSH;
    fakeDb.state.source = source();
    const drive = fakeDrive();
    await syncGoogleDrive("src-1", ctx);
    const body = drive.changes.watch.mock.calls[0][0].requestBody;
    expect(body).toMatchObject({ type: "web_hook", address: "https://noviant.krishilagrawal.dev/api/webhooks/drive" });
    expect(body.token.length).toBeGreaterThanOrEqual(40);
    const channel = (fakeDb.state.source!.syncCursor as { driveChannel: Record<string, unknown> }).driveChannel;
    expect(channel).toMatchObject({ id: body.id, token: body.token, resourceId: "res-1" });
    expect(vi.mocked(enqueue)).toHaveBeenCalledWith(
      "google.drive_watch_renew",
      { sourceId: "src-1" },
      expect.objectContaining({ dedupeKey: "google.drive_watch_renew:src-1" })
    );
  });

  it("a failed watch (domain not verified) does not fail the sync", async () => {
    delete process.env.GOOGLE_DRIVE_PUSH;
    fakeDb.state.source = source();
    const drive = fakeDrive();
    drive.changes.watch.mockRejectedValue(googleError(401, "push.webhookUrlUnauthorized", "Unauthorized WebHook callback channel"));
    await expect(syncGoogleDrive("src-1", ctx)).resolves.toEqual({});
    expect((fakeDb.state.source!.syncCursor as Record<string, unknown>).channelError).toBeTruthy();
  });

  it("the renewal job renews an expiring channel, stops the old one and reschedules itself", async () => {
    delete process.env.GOOGLE_DRIVE_PUSH;
    const old = { id: "old", token: "t", resourceId: "res-old", expiration: Date.now() + 3600_000 };
    fakeDb.state.source = source({ syncCursor: { driveChannel: old } });
    const drive = fakeDrive();
    const err = await handleDriveWatchRenew({ sourceId: "src-1" }).catch(e => e);
    expect(err?.delayMs).toBeGreaterThan(5 * 86_400_000 - CHANNEL_RENEW_BEFORE_MS);
    expect(drive.changes.watch).toHaveBeenCalled();
    expect(drive.channels.stop).toHaveBeenCalledWith({ requestBody: { id: "old", resourceId: "res-old" } });
  });

  it("the renewal job only reschedules when the channel is still fresh, and stops for deleted sources", async () => {
    delete process.env.GOOGLE_DRIVE_PUSH;
    const fresh = { id: "c", token: "t", resourceId: "r", expiration: Date.now() + 5 * 86_400_000 };
    fakeDb.state.source = source({ syncCursor: { driveChannel: fresh } });
    const drive = fakeDrive();
    const err = await handleDriveWatchRenew({ sourceId: "src-1" }).catch(e => e);
    expect(drive.changes.watch).not.toHaveBeenCalled();
    expect(err?.delayMs).toBeGreaterThan(3 * 86_400_000);

    fakeDb.state.source = null;
    await expect(handleDriveWatchRenew({ sourceId: "src-1" })).resolves.toBeUndefined();
  });
});

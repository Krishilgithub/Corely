/**
 * Source routes: secrets never leave the server (GET /api/sources, status, duplicate, config),
 * a scope change queues a sync, and disconnecting cleans up provider push without blocking.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { sourceSyncDedupeKey } from "@/lib/jobs/source-sync";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);
vi.mock("@/modules/sources/connectors/google-drive", () => ({ stopDriveWatch: vi.fn(async () => "stopped") }));
vi.mock("@/modules/sources/connectors/github-webhooks", () => ({ removeCreatedRepoHooks: vi.fn(async () => ({ removed: 2, failed: 0 })) }));

const { stopDriveWatch } = await import("@/modules/sources/connectors/google-drive");
const { removeCreatedRepoHooks } = await import("@/modules/sources/connectors/github-webhooks");
const { GET: listSources } = await import("./route");
const { GET: sourceStatus } = await import("./[sourceId]/status/route");
const { POST: duplicate } = await import("./[sourceId]/duplicate/route");
const { POST: saveConfig } = await import("./[sourceId]/config/route");
const { DELETE: disconnect } = await import("./[sourceId]/route");

const SECRET = "ENC-WEBHOOK-SECRET-xyz";
const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://test${url}`, init);
const sid = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) });

describeDb("source routes keep secrets and clean up (DB)", () => {
  let fx: AccessFixture;
  let github: { id: string };
  let drive: { id: string };
  const inline = process.env.JOBS_RUN_INLINE;

  beforeAll(async () => {
    process.env.JOBS_RUN_INLINE = "false"; // no `after()` outside a request
    fx = await createAccessFixture();
    github = await prisma.source.create({
      data: {
        workspaceId: fx.workspace.id,
        userId: fx.users.admin.id,
        type: "github",
        name: "Acme GitHub",
        status: "synced",
        accessToken: "ENC-ACCESS-TOKEN",
        config: { login: "acme-bot", permissions: "everyone", selectedRepos: ["acme/api"], webhookSecret: SECRET, nested: { channelToken: "CHAN-TOKEN" } },
        syncCursor: { version: 2, repos: { "1": { fullName: "acme/api", hookId: 7 } } },
      },
    });
    drive = await prisma.source.create({
      data: {
        workspaceId: fx.workspace.id,
        userId: fx.users.admin.id,
        type: "google_drive",
        name: "Team Drive",
        status: "synced",
        refreshToken: "ENC-REFRESH",
        config: { permissions: "everyone", folderIds: ["f1"], folderNames: ["Specs"] },
        syncCursor: { driveChannel: { id: "chan", token: "DRIVE-CHANNEL-TOKEN", resourceId: "res" } },
      },
    });
  });
  afterAll(async () => {
    process.env.JOBS_RUN_INLINE = inline;
    if (fx) await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await fx?.cleanup();
  });
  beforeEach(() => {
    vi.mocked(stopDriveWatch).mockClear();
    vi.mocked(removeCreatedRepoHooks).mockClear();
  });

  it("GET /api/sources never returns webhook secrets or tokens", async () => {
    for (const user of [fx.users.admin, fx.users.dev]) {
      actAs(user);
      const res = await listSources();
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain("CHAN-TOKEN");
      expect(body).not.toContain("ENC-ACCESS-TOKEN");
      const row = JSON.parse(body).data.sources.find((s: { id: string }) => s.id === github.id);
      expect(row.config).toEqual({ login: "acme-bot", permissions: "everyone", selectedRepos: ["acme/api"], nested: {} });
    }
  });

  it("the status route strips them too", async () => {
    actAs(fx.users.admin);
    const res = await sourceStatus(req("/x"), sid(github.id));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain(SECRET);
    expect(JSON.parse(body).data.config.login).toBe("acme-bot");
  });

  it("a duplicate never copies secrets", async () => {
    actAs(fx.users.admin);
    const res = await duplicate(req("/x", { method: "POST" }), sid(github.id));
    expect(res.status).toBe(200);
    const copy = (await res.json()).data;
    const row = await prisma.source.findUniqueOrThrow({ where: { id: copy.id } });
    expect(JSON.stringify(row.config)).not.toContain(SECRET);
    expect(row.accessToken).toBeNull();
    await prisma.source.delete({ where: { id: copy.id } });
  });

  it("a scope change queues a sync; the same scope or a visibility change does not", async () => {
    actAs(fx.users.admin);
    const key = sourceSyncDedupeKey(github.id);
    await prisma.job.deleteMany({ where: { dedupeKey: key } });

    const same = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ selectedRepos: ["acme/api"] }) }), sid(github.id));
    expect(same.status).toBe(200);
    expect((await same.json()).data.syncQueued).toBe(false);
    const visibility = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ permissions: "everyone" }) }), sid(github.id));
    expect((await visibility.json()).data.syncQueued).toBe(false);
    expect(await prisma.job.findUnique({ where: { dedupeKey: key } })).toBeNull();

    const changed = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ selectedRepos: ["acme/api", "acme/web"] }) }), sid(github.id));
    expect(changed.status).toBe(200);
    const body = await changed.json();
    expect(body.data.syncQueued).toBe(true);
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const job = await prisma.job.findUnique({ where: { dedupeKey: key } });
    expect(job).toMatchObject({ type: "source.sync", status: "queued", workspaceId: fx.workspace.id });
    expect(job?.payload).toMatchObject({ sourceId: github.id, trigger: "manual" });

    // Drive folders too (including clearing them back to the whole drive).
    const driveKey = sourceSyncDedupeKey(drive.id);
    const cleared = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ folderIds: [] }) }), sid(drive.id));
    expect((await cleared.json()).data.syncQueued).toBe(true);
    expect(await prisma.job.findUnique({ where: { dedupeKey: driveKey } })).not.toBeNull();
    await prisma.job.deleteMany({ where: { dedupeKey: { in: [key, driveKey] } } });
  });

  it("someone who can't manage the source can't change its scope", async () => {
    actAs(fx.users.dev);
    const res = await saveConfig(req("/x", { method: "POST", body: JSON.stringify({ selectedRepos: ["evil/repo"] }) }), sid(github.id));
    expect(res.status).toBe(403);
    expect(await prisma.job.findUnique({ where: { dedupeKey: sourceSyncDedupeKey(github.id) } })).toBeNull();
  });

  it("disconnecting stops Drive push and removes GitHub webhooks, and a failing clean-up never blocks it", async () => {
    actAs(fx.users.admin);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(stopDriveWatch).mockRejectedValueOnce(new Error("Google is down"));
    const d = await disconnect(req("/x", { method: "DELETE" }), sid(drive.id));
    expect(d.status).toBe(200);
    expect(vi.mocked(stopDriveWatch).mock.calls[0][0]).toMatchObject({ id: drive.id, refreshToken: "ENC-REFRESH" });
    expect(await prisma.source.findUnique({ where: { id: drive.id } })).toBeNull();

    const g = await disconnect(req("/x", { method: "DELETE" }), sid(github.id));
    expect(g.status).toBe(200);
    expect(vi.mocked(removeCreatedRepoHooks).mock.calls[0][0]).toMatchObject({ id: github.id, accessToken: "ENC-ACCESS-TOKEN" });
    expect(await prisma.source.findUnique({ where: { id: github.id } })).toBeNull();
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: fx.workspace.id, action: "source.delete", targetId: github.id } });
    expect(audit?.details).toContain('"removed":2');

    // Other source types have nothing to clean up.
    await disconnect(req("/x", { method: "DELETE" }), sid(fx.sources.adminSlack.id));
    expect(stopDriveWatch).toHaveBeenCalledTimes(1);
    expect(removeCreatedRepoHooks).toHaveBeenCalledTimes(1);
  });
});

/** Duplicating a Google source: the owner's encrypted grant is reused, nobody else's (DB). */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { POST: duplicate } = await import("./route");
const req = () => new NextRequest("http://test/x", { method: "POST" });
const sid = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) });

describeDb("POST /api/sources/:id/duplicate for Google sources (DB)", () => {
  let fx: AccessFixture;
  let drive: { id: string };
  let bare: { id: string };
  const expiry = new Date("2026-12-01T00:00:00Z");

  beforeAll(async () => {
    fx = await createAccessFixture();
    drive = await prisma.source.create({
      data: {
        workspaceId: fx.workspace.id,
        userId: fx.users.admin.id,
        type: "google_drive",
        name: "Team Drive",
        status: "synced",
        accessToken: "ENC-ACCESS",
        refreshToken: "ENC-REFRESH",
        tokenExpiry: expiry,
        config: { permissions: "everyone", folderIds: ["f1"], folderNames: ["Specs"], webhookSecret: "S3CRET" },
        syncCursor: { driveChannel: { id: "chan", token: "DRIVE-CHANNEL-TOKEN", resourceId: "res" } },
      },
    });
    bare = await prisma.source.create({
      data: { workspaceId: fx.workspace.id, userId: fx.users.admin.id, type: "google_drive", name: "Signed out", config: { permissions: "everyone" } },
    });
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  it("the person who connected it gets a copy with the same encrypted grant, no folders, no cursor or secrets", async () => {
    actAs(fx.users.admin);
    const res = await duplicate(req(), sid(drive.id));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain("ENC-");
    const row = await prisma.source.findUniqueOrThrow({ where: { id: JSON.parse(body).data.id } });
    expect(row).toMatchObject({ userId: fx.users.admin.id, type: "google_drive", accessToken: "ENC-ACCESS", refreshToken: "ENC-REFRESH", status: "idle" });
    expect(row.tokenExpiry?.toISOString()).toBe(expiry.toISOString());
    expect(row.config).not.toHaveProperty("folderIds");
    expect(JSON.stringify(row.config)).not.toContain("S3CRET");
    expect(row.syncCursor).toEqual({});
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: fx.workspace.id, action: "source.duplicate", targetId: row.id } });
    expect(audit?.details).toContain("sharesGoogleGrant");
    await prisma.source.delete({ where: { id: row.id } });
  });

  it("someone else who can read the source is refused (it would run on another person's Google account)", async () => {
    actAs(fx.users.dev);
    const before = await prisma.source.count({ where: { workspaceId: fx.workspace.id } });
    const res = await duplicate(req(), sid(drive.id));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Connect Google with your own account/);
    expect(await prisma.source.count({ where: { workspaceId: fx.workspace.id } })).toBe(before);
  });

  it("a Google source with no saved sign-in asks for a reconnect instead of making a dead copy", async () => {
    actAs(fx.users.admin);
    const res = await duplicate(req(), sid(bare.id));
    expect(res.status).toBe(409);
  });
});

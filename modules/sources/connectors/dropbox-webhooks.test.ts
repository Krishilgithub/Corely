import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { GET, POST } from "@/app/api/webhooks/dropbox/route";
import { dropboxChallenge, dropboxNotifiedAccounts, signDropboxPayload, verifyDropboxSignature } from "./dropbox-webhooks";

const SECRET = "dropbox-app-secret";

describe("Dropbox webhook helpers", () => {
  it("verifies X-Dropbox-Signature with the app secret", () => {
    const body = JSON.stringify({ list_folder: { accounts: ["dbid:a"] } });
    const sig = signDropboxPayload(body, SECRET);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyDropboxSignature(body, sig, SECRET)).toBe(true);
    expect(verifyDropboxSignature(body, sig, "other")).toBe(false);
    expect(verifyDropboxSignature(`${body}x`, sig, SECRET)).toBe(false);
    expect(verifyDropboxSignature(body, null, SECRET)).toBe(false);
    expect(verifyDropboxSignature(body, sig, undefined)).toBe(false);
  });
  it("echoes only plain challenge tokens and reads account ids", () => {
    expect(dropboxChallenge("abc-123_X")).toBe("abc-123_X");
    expect(dropboxChallenge("<script>")).toBeNull();
    expect(dropboxChallenge(null)).toBeNull();
    expect(dropboxNotifiedAccounts({ list_folder: { accounts: ["dbid:a", "dbid:a", 5, "dbid:b"] }, delta: { users: [1] } })).toEqual(["dbid:a", "dbid:b"]);
  });
  it("GET answers the verification challenge as plain text", async () => {
    const res = await GET(new NextRequest("https://x.test/api/webhooks/dropbox?challenge=xyz789"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("xyz789");
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await GET(new NextRequest("https://x.test/api/webhooks/dropbox?challenge=%3Cb%3E"))).status).toBe(400);
  });
});

describeDb("POST /api/webhooks/dropbox (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let other: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const original = process.env.DROPBOX_APP_SECRET;
  const account = `dbid:${Date.now()}`;

  beforeAll(async () => {
    process.env.DROPBOX_APP_SECRET = SECRET;
    fx = await createWorkspaceFixture("dropbox");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { dropboxAccountId: account } } });
    other = await createWorkspaceFixture("dropbox");
    await prisma.source.update({ where: { id: other.source.id }, data: { config: { dropboxAccountId: `${account}-other` } } });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [fx.workspace.id, other.workspace.id] } } });
  });
  afterAll(async () => {
    process.env.DROPBOX_APP_SECRET = original;
    await deleteWorkspaceFixture(fx.workspace.id);
    await deleteWorkspaceFixture(other.workspace.id);
  });

  const post = (body: string, signature: string) =>
    POST(new NextRequest("https://x.test/api/webhooks/dropbox", { method: "POST", body, headers: { "x-dropbox-signature": signature } }));
  const jobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });

  it("refuses bad signatures and queues a sync only for the named account", async () => {
    const body = JSON.stringify({ list_folder: { accounts: [account] } });
    expect((await post(body, signDropboxPayload(body, "wrong"))).status).toBe(401);
    expect((await post(body, "")).status).toBe(401);
    expect(await jobs(fx.workspace.id)).toHaveLength(0);

    const res = await post(body, signDropboxPayload(body, SECRET));
    expect(res.status).toBe(200);
    const queued = await jobs(fx.workspace.id);
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({ sourceId: fx.source.id, trigger: "webhook", hint: { provider: "dropbox" } });
    expect(await jobs(other.workspace.id)).toHaveLength(0);
    // A second notification merges into the queued sync.
    await post(body, signDropboxPayload(body, SECRET));
    expect(await jobs(fx.workspace.id)).toHaveLength(1);
  });

  it("is unavailable without the app secret", async () => {
    delete process.env.DROPBOX_APP_SECRET;
    const body = JSON.stringify({ list_folder: { accounts: [account] } });
    expect((await post(body, signDropboxPayload(body, SECRET))).status).toBe(503);
    process.env.DROPBOX_APP_SECRET = SECRET;
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { sanitizeNotificationText } from "./sanitize";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { GET: list, PATCH: markAll } = await import("./route");
const { PATCH: markOne } = await import("./[id]/read/route");

const req = (url: string) => new NextRequest(`http://test${url}`);
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("sanitizeNotificationText", () => {
  it("removes tokens, signed URLs, stack traces and database internals", () => {
    const raw = [
      "Slack sync failed: invalid_auth for token xoxb-1234567890-abcdefghijkl",
      "    at syncSlack (/var/task/modules/sources/connectors/slack.ts:42:11)",
      "    at async POST (/var/task/app/api/sources/sync/route.ts:9:3)",
    ].join("\n");
    const out = sanitizeNotificationText(raw);
    expect(out).not.toContain("xoxb-");
    expect(out).not.toContain("/var/task");
    expect(out).toContain("Slack sync failed");

    expect(sanitizeNotificationText("Fetch https://x.test/file?X-Amz-Signature=abc123&token=zzz failed")).toBe("Fetch https://x.test/file failed");
    expect(sanitizeNotificationText("Authorization: Bearer ya29.a0AfH6SMBxyzxyzxyzxyz")).not.toContain("ya29");
    expect(sanitizeNotificationText("GitHub: ghp_abcdefghijklmnopqrstuvwxyz0123456789")).not.toContain("ghp_"); // gitleaks:allow (fake test value)
    expect(sanitizeNotificationText("Drive sync failed: Invalid `prisma.document.create()` invocation: unique constraint")).toBe(
      "Drive sync failed: an internal error occurred.",
    );
    expect(sanitizeNotificationText("db at postgresql://user:pw@host:5432/db is down")).not.toContain("pw@host");
  });
  it("keeps ordinary text and limits length", () => {
    expect(sanitizeNotificationText("Jane Doe has been invited to join the workspace.")).toBe("Jane Doe has been invited to join the workspace.");
    expect(sanitizeNotificationText("x ".repeat(400)).length).toBeLessThanOrEqual(300);
  });
});

describeDb("per-user notification read state (DB)", () => {
  let fx: AccessFixture;
  let broadcast: string;
  let toDev: string;
  let legacyRead: string;

  beforeAll(async () => {
    fx = await createAccessFixture();
    broadcast = (await prisma.notification.create({ data: { workspaceId: fx.workspace.id, title: "Sync done", message: "All good" } })).id;
    toDev = (
      await prisma.notification.create({ data: { workspaceId: fx.workspace.id, userId: fx.users.dev.id, title: "For dev", message: "Only dev" } })
    ).id;
    // Read before per-user reads existed: stays read for everyone.
    legacyRead = (
      await prisma.notification.create({ data: { workspaceId: fx.workspace.id, title: "Old", message: "Old", isRead: true } })
    ).id;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const state = async () => {
    const body = await (await list(req("/api/notifications?limit=50"))).json();
    const byId = new Map(body.data.notifications.map((n: { id: string; isRead: boolean }) => [n.id, n.isRead]));
    return { byId, unread: body.data.unreadCount as number };
  };

  it("users only see their own and broadcast notifications", async () => {
    actAs(fx.users.finance);
    const { byId } = await state();
    expect(byId.has(broadcast)).toBe(true);
    expect(byId.has(toDev)).toBe(false);
    expect((await markOne(req("/x"), idCtx(toDev))).status).toBe(404);
  });

  it("a broadcast one person reads stays unread for everyone else", async () => {
    actAs(fx.users.dev);
    expect((await state()).byId.get(broadcast)).toBe(false);
    expect((await markOne(req("/x"), idCtx(broadcast))).status).toBe(200);
    const dev = await state();
    expect(dev.byId.get(broadcast)).toBe(true);
    expect(dev.byId.get(legacyRead)).toBe(true);
    expect(dev.unread).toBe(1); // toDev

    actAs(fx.users.finance);
    const fin = await state();
    expect(fin.byId.get(broadcast)).toBe(false);
    expect(fin.unread).toBe(1);
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: broadcast } });
    expect(row.isRead).toBe(false);
  });

  it("mark-all-read is per user", async () => {
    actAs(fx.users.finance);
    const res = await markAll();
    expect((await res.json()).data.updated).toBe(1);
    expect((await state()).unread).toBe(0);

    actAs(fx.users.admin);
    expect((await state()).byId.get(broadcast)).toBe(false);
    actAs(fx.users.dev);
    expect((await state()).byId.get(toDev)).toBe(false);
  });

  it("signed-out callers get 401", async () => {
    actAs(null);
    expect((await list(req("/api/notifications"))).status).toBe(401);
    expect((await markAll()).status).toBe(401);
  });
});

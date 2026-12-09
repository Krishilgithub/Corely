import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { Prisma } from "@prisma/client";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { upsertDocument } from "@/modules/sources/pipeline";
import { enqueueSourceSync, SETUP_WINDOW_MS } from "@/lib/jobs/source-sync";
import { actionModeFor, applyConnectDefaults, isConnectorOff, purgeExcludedDocuments } from "./connector-policy-server";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));

describeDb("connector policy at the choke points (Postgres, embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;

  const setPolicy = (connectors: Record<string, unknown>, defaultAvailability = "on") =>
    prisma.workspace.update({
      where: { id: fx.workspace.id },
      data: { settings: { connectorPolicy: { defaultAvailability, connectors } } as Prisma.InputJsonObject },
    });

  beforeAll(async () => {
    fx = await createWorkspaceFixture("notion");
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(async () => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
    await setPolicy({});
  });

  it("indexing leaves out excluded items and removes a copy stored before the rule", async () => {
    const kept = await upsertDocument({ sourceId: fx.source.id, externalId: "p1", title: "Roadmap", content: "plans" });
    expect(kept.status).toBe("added");
    const before = await upsertDocument({ sourceId: fx.source.id, externalId: "p2", title: "Salary bands 2027", content: "numbers" });
    expect(before.status).toBe("added");

    await setPolicy({ notion: { exclude: { keywords: ["salary"], locations: [], olderThanMonths: null, fileTypes: [] } } });
    const again = await upsertDocument({ sourceId: fx.source.id, externalId: "p2", title: "Salary bands 2027", content: "numbers v2" });
    expect(again.status).toBe("excluded");
    expect(await prisma.document.findFirst({ where: { sourceId: fx.source.id, externalId: "p2" } })).toBeNull();

    const fresh = await upsertDocument({ sourceId: fx.source.id, externalId: "p3", title: "Offer: salary", content: "x" });
    expect(fresh).toMatchObject({ status: "excluded", documentId: "" });
    expect(embed).toHaveBeenCalledTimes(2);
  });

  it("purges already-indexed matches when a source's own rules change", async () => {
    await upsertDocument({ sourceId: fx.source.id, externalId: "q1", title: "Exec offsite notes", content: "a", metadata: { scopes: [{ type: "page", id: "x", name: "Exec" }] } });
    await upsertDocument({ sourceId: fx.source.id, externalId: "q2", title: "Team wiki", content: "b" });
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { config: { exclude: { keywords: [], locations: ["exec"], olderThanMonths: null, fileTypes: [] } } },
    });
    expect(await purgeExcludedDocuments(fx.source.id)).toBe(1);
    const titles = (await prisma.document.findMany({ where: { sourceId: fx.source.id }, select: { title: true } })).map(d => d.title);
    expect(titles).toContain("Team wiki");
    expect(titles).not.toContain("Exec offsite notes");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: {} } });
  });

  it("a new source gets the admin's default visibility and schedule, and its first sync waits for setup", async () => {
    await setPolicy({ notion: { defaultVisibility: "private", defaultIntervalMinutes: 360 } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: {}, lastSyncedAt: null, syncIntervalMinutes: 60 } });
    const t0 = Date.now();
    const job = await enqueueSourceSync(fx.source, "connect");
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.config).toMatchObject({ permissions: "private" });
    expect(source.syncIntervalMinutes).toBe(360);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.runAt.getTime()).toBeGreaterThanOrEqual(t0 + SETUP_WINDOW_MS - 1000);
    // Start sync in the setup sheet pulls it forward.
    await enqueueSourceSync(fx.source, "manual");
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).runAt.getTime()).toBeLessThan(t0 + 5000);
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });

  it("an explicit visibility from the connect callback is kept", async () => {
    await setPolicy({ notion: { defaultVisibility: "private" } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { permissions: "everyone" }, lastSyncedAt: null } });
    await applyConnectDefaults(fx.source.id);
    expect((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config).toMatchObject({ permissions: "everyone" });
  });

  it("turned off and read only", async () => {
    await setPolicy({ notion: { availability: "off" }, slack: { actions: "read_only" } });
    expect(await isConnectorOff(fx.workspace.id, "notion")).toBe(true);
    expect(await isConnectorOff(fx.workspace.id, "github")).toBe(false);
    expect(await actionModeFor(fx.workspace.id, "slack")).toBe("read_only");
    expect(await actionModeFor(fx.workspace.id, "http")).toBe("allowed");
  });
});

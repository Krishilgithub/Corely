import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { prisma } from "@/lib/db";
import { describeDb } from "@/lib/test-utils";
import { SYNCABLE_SOURCE_TYPES } from "@/lib/jobs/connectors";
import { startSyncRun } from "@/modules/sources/pipeline";
import { validateCandidate } from "@/lib/workflows/composer";
import { actionAvailability, getAction } from "@/lib/actions/registry";
import {
  DEMO_QUESTIONS,
  DEMO_SOURCES,
  DEMO_TOKEN,
  createDemoSource,
  demoDates,
  describeDemoAction,
  isDemoSettings,
  isDemoSourceConfig,
  isDemoWorkspace,
  resetDemoWorkspace,
  seedDemoWorkspace,
  simulateDemoAction,
  syncDemoSource,
} from "@/lib/demo";
import { DEMO_WORKFLOWS, demoInsights, demoMemories } from "@/lib/demo/dataset";

const d = demoDates(new Date("2026-12-11T09:00:00Z"));

describe("demo dataset", () => {
  it("has sample data for every connector Noviant can sync, and nothing else", () => {
    const types = DEMO_SOURCES.map((s) => s.type).sort();
    expect(new Set(types).size).toBe(types.length);
    expect(types).toEqual([...SYNCABLE_SOURCE_TYPES].filter((t) => t !== "upload").sort());
  });

  it("gives every source documents with unique ids and real content", () => {
    for (const spec of DEMO_SOURCES) {
      const docs = spec.docs(d);
      expect(docs.length, spec.type).toBeGreaterThan(0);
      expect(new Set(docs.map((x) => x.id)).size, spec.type).toBe(docs.length);
      for (const doc of docs) {
        expect(doc.title.trim().length, `${spec.type}/${doc.id}`).toBeGreaterThan(0);
        expect(doc.content.length, `${spec.type}/${doc.id}`).toBeGreaterThan(40);
      }
    }
  });

  it("only uses example.* addresses, never a real domain", () => {
    const text = JSON.stringify([DEMO_SOURCES.map((s) => s.docs(d)), demoMemories(d), demoInsights(d), DEMO_WORKFLOWS]);
    const emails = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) expect(e, e).toMatch(/@[\w-]+\.example$/);
  });

  it("links every replaced memory to one that exists", () => {
    const memories = demoMemories(d);
    const keys = new Set(memories.map((m) => m.key));
    for (const m of memories.filter((x) => x.supersededBy)) expect(keys.has(m.supersededBy!)).toBe(true);
  });

  it.each(DEMO_WORKFLOWS.map((w) => [w.title, w] as const))("%s saves as a valid automation", (_title, w) => {
    const checked = validateCandidate({
      title: w.title,
      desc: w.desc,
      icon: w.icon,
      enabled: false,
      trigger: { type: "schedule", cron: w.cron, timezone: "UTC" },
      definition: { steps: w.steps, minutesSaved: w.minutesSaved },
    });
    if (!checked.ok) throw new Error(checked.error);
  });

  it("offers questions to try", () => {
    expect(DEMO_QUESTIONS.length).toBeGreaterThanOrEqual(3);
  });
});

describe("demo flags and simulated actions", () => {
  it("recognises demo workspaces and sources only by an explicit flag", () => {
    expect(isDemoSettings({ demo: true })).toBe(true);
    expect(isDemoSettings({ demo: "true" })).toBe(false);
    expect(isDemoSettings(null)).toBe(false);
    expect(isDemoSourceConfig({ demo: true, visibility: "everyone" })).toBe(true);
    expect(isDemoSourceConfig({})).toBe(false);
  });

  it("describes what an action would have done, and says it was not sent", () => {
    const slack = describeDemoAction({ type: "slack.post_message", label: "Post to Slack" }, { channel: "#sales", text: "Pipeline   moved" });
    expect(slack).toEqual({ summary: "Posted to #sales (demo, not sent)", detail: "Pipeline moved" });
    const email = describeDemoAction({ type: "email.send", label: "Send email" }, { to: ["a@x.example", "b@x.example"], subject: "Hi", body: "There" });
    expect(email.summary).toBe("Emailed a@x.example, b@x.example (demo, not sent)");
    const other = describeDemoAction({ type: "hubspot.update_deal_stage", label: "Update deal stage" }, { dealId: "1" });
    expect(other.summary).toBe("Update deal stage (demo, not sent)");
  });
});

describeDb("demo workspace (Postgres, embeddings unavailable)", () => {
  let workspaceId: string;
  let user: { id: string; name: string | null; email: string };

  beforeAll(async () => {
    const tag = Math.random().toString(36).slice(2, 10);
    const ws = await prisma.workspace.create({ data: { name: `Demo test ${tag}`, slug: `demo-test-${tag}`, settings: { demo: true } } });
    workspaceId = ws.id;
    const u = await prisma.user.create({ data: { workspaceId, email: `demo-${tag}@demo.test`, name: "Demo Tester" } });
    user = { id: u.id, name: u.name, email: u.email };
    process.env.DEMO_SYNC_DELAY_MS = "0";
  });
  afterAll(async () => {
    delete process.env.DEMO_SYNC_DELAY_MS;
    await prisma.notification.deleteMany({ where: { workspaceId } });
    await prisma.source.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  });
  beforeEach(() => {
    embed.mockReset();
    // Production today: the embeddings key is refused. Demo sources still index (keyword search).
    embed.mockRejectedValue(new Error("OpenAI embeddings request refused (403)."));
  });

  it("seeds the core sources, memory, insights and automations", async () => {
    const { sources } = await seedDemoWorkspace(workspaceId, user);
    expect(sources.map((s) => s.type).sort()).toEqual(DEMO_SOURCES.filter((s) => s.core).map((s) => s.type).sort());
    const stored = await prisma.source.findMany({ where: { workspaceId } });
    for (const s of stored) {
      expect(s.accessToken).toBe(DEMO_TOKEN);
      expect(isDemoSourceConfig(s.config)).toBe(true);
    }
    expect(await prisma.orgMemory.count({ where: { workspaceId, status: "superseded", supersededBy: { not: null } } })).toBeGreaterThan(0);
    expect(await prisma.insight.count({ where: { workspaceId } })).toBe(demoInsights(d).length);
    const workflows = await prisma.workflow.findMany({ where: { workspaceId } });
    expect(workflows).toHaveLength(DEMO_WORKFLOWS.length);
    expect(workflows.every((w) => !w.enabled)).toBe(true);
    expect(await isDemoWorkspace(workspaceId)).toBe(true);
  });

  it("syncs sample documents through the real pipeline without embeddings", async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId, type: "hubspot" } });
    const run = await startSyncRun({ sourceId: source.id, trigger: "manual" });
    const result = await syncDemoSource(source.id, { runId: run.id, trigger: "manual" });
    expect(result).toEqual({});

    const docs = await prisma.document.findMany({ where: { sourceId: source.id } });
    expect(docs).toHaveLength(DEMO_SOURCES.find((s) => s.type === "hubspot")!.docs(d).length);
    expect(docs.every((doc) => doc.indexStatus === "indexed")).toBe(true);
    const chunks = await prisma.$queryRaw<Array<{ total: bigint; vectors: bigint; models: bigint }>>`
      SELECT count(*) AS total, count(embedding) AS vectors, count(embedding_model) AS models
      FROM document_chunks WHERE source_id = ${source.id}::uuid`;
    expect(Number(chunks[0].total)).toBeGreaterThan(0);
    expect(Number(chunks[0].vectors)).toBe(0);
    expect(Number(chunks[0].models)).toBe(0);
  });

  it("restricts documents that are private in the tool", async () => {
    const spec = DEMO_SOURCES.find((s) => s.docs(d).some((doc) => doc.restrictedTo?.length));
    expect(spec).toBeDefined();
    const created = (await prisma.source.findFirst({ where: { workspaceId, type: spec!.type } })) ?? (await createDemoSource(workspaceId, user.id, spec!.type));
    const run = await startSyncRun({ sourceId: created!.id, trigger: "manual" });
    await syncDemoSource(created!.id, { runId: run.id, trigger: "manual" });
    const restricted = spec!.docs(d).find((doc) => doc.restrictedTo?.length)!;
    const doc = await prisma.document.findFirstOrThrow({ where: { sourceId: created!.id, externalId: restricted.id } });
    expect(doc.aclMode).toBe("restricted");
  });

  it("connects any other connector with sample data", async () => {
    const extra = DEMO_SOURCES.find((s) => !s.core)!;
    const source = await createDemoSource(workspaceId, user.id, extra.type);
    expect(source).toMatchObject({ type: extra.type, name: extra.name });
    expect(await createDemoSource(workspaceId, user.id, "not_a_tool")).toBeNull();
  });

  it("makes outside actions available and records them instead of sending", async () => {
    const action = getAction("slack.post_message")!;
    expect(await actionAvailability(action, workspaceId, user.id)).toEqual({ available: true });
    const out = await simulateDemoAction(action, { workspaceId, actorId: user.id, runId: null }, { channel: "#sales", text: "Weekly pipeline" });
    expect(out).toMatchObject({ demo: true, simulated: true, summary: "Posted to #sales (demo, not sent)" });
    const note = await prisma.notification.findFirstOrThrow({ where: { workspaceId, userId: user.id }, orderBy: { createdAt: "desc" } });
    expect(note.title).toBe("Posted to #sales (demo, not sent)");
  });

  it("resets to the seeded state", async () => {
    await prisma.workflow.updateMany({ where: { workspaceId }, data: { title: "Changed on stage" } });
    const { sources } = await resetDemoWorkspace(workspaceId, user);
    expect(sources.length).toBe(DEMO_SOURCES.filter((s) => s.core).length);
    expect(await prisma.document.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.workflow.count({ where: { workspaceId, title: "Changed on stage" } })).toBe(0);
    expect(await prisma.source.count({ where: { workspaceId } })).toBe(sources.length);
  });

  it("refuses to reset a workspace that is not a demo", async () => {
    const ws = await prisma.workspace.create({ data: { name: "Real", slug: `real-${Date.now().toString(36)}` } });
    try {
      await expect(resetDemoWorkspace(ws.id, user)).rejects.toThrow(/demo/);
      expect(await isDemoWorkspace(ws.id)).toBe(false);
    } finally {
      await prisma.workspace.delete({ where: { id: ws.id } });
    }
  });
});

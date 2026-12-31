/**
 * Demo mode: a workspace filled with Fieldwise, a fictional company (./dataset.ts), for showing
 * Noviant end to end on a stage. Nothing in a demo workspace reaches a real tool:
 *
 *  - Demo sources hold DEMO_TOKEN instead of OAuth tokens. Their sync (syncDemoSource) feeds the
 *    sample documents through the real ingestion pipeline: a SyncRun, parsing, chunking, access
 *    rows and embeddings (keyword-only chunks if embeddings are unavailable). A short pause between
 *    documents lets the audience watch the Pipeline page fill up.
 *  - Actions that would change another tool (post to Slack, send email, update HubSpot…) still
 *    wait for approval, but then only record what they would have done (simulateDemoAction).
 *  - Ask, memory, insights, automations and approvals are the real product.
 */
import { prisma } from "@/lib/db";
import { upsertDocument, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { definitionSchema, legacyTriggerColumns } from "@/lib/workflows/definition";
import type { Prisma } from "@prisma/client";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { DEMO_SOURCES, DEMO_WORKFLOWS, demoInsights, demoMemories, type DemoDates, type DemoMemory, type DemoSourceSpec } from "./dataset";
import { DEMO_TOKEN } from "./flags";

export { DEMO_TOKEN, isDemoSettings, isDemoSourceConfig } from "./flags";
export { DEMO_COMPANY, DEMO_QUESTIONS, DEMO_SOURCES } from "./dataset";
import { isDemoWorkspace } from "./actions";
export { describeDemoAction, simulateDemoAction, isDemoWorkspace } from "./actions";

const DAY_MS = 86_400_000;

/** Short dates relative to `now`, e.g. "Mon 21 Dec". */
export function demoDates(now: Date = new Date()): DemoDates {
  return {
    day(offset: number) {
      return new Date(now.getTime() + offset * DAY_MS).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    },
  };
}

export function demoSpecFor(type: string): DemoSourceSpec | undefined {
  return DEMO_SOURCES.find((s) => s.type === type);
}


/** Pause between documents in a demo sync, so the Pipeline page shows them arrive. */
function syncDelayMs(): number {
  const raw = Number(process.env.DEMO_SYNC_DELAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 300;
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** Add a demo source of `type` (no OAuth). Returns null for a type the demo has no data for. */
export async function createDemoSource(workspaceId: string, userId: string, type: string) {
  const spec = demoSpecFor(type);
  if (!spec) return null;
  return prisma.source.create({
    data: {
      workspaceId,
      userId,
      type,
      name: spec.name,
      status: "idle",
      accessToken: DEMO_TOKEN,
      config: { demo: true, visibility: "everyone" },
      scheduleEnabled: false,
    },
    select: { id: true, workspaceId: true, type: true, name: true },
  });
}

function accessFor(restrictedTo: string[] | undefined): DocumentAccessInput {
  if (!restrictedTo?.length) return { mode: "source" };
  return { mode: "restricted", principals: restrictedTo.map((id) => ({ type: "email" as const, id })) };
}

/** The `source.sync` connector for demo sources (lib/jobs/source-sync.ts picks it by the source's config). */
export async function syncDemoSource(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult> {
  const source = await prisma.source.findUnique({ where: { id: sourceId }, select: { id: true, type: true } });
  if (!source) return { status: "failed", error: "Source not found" };
  const spec = demoSpecFor(source.type);
  if (!spec) return { status: "failed", error: `The demo has no sample data for ${source.type}.` };

  const now = Date.now();
  const pause = syncDelayMs();
  let failed = 0;
  for (const doc of spec.docs(demoDates(new Date(now)))) {
    await sleep(pause);
    const result = await upsertDocument({
      runId: ctx.runId,
      sourceId: source.id,
      externalId: doc.id,
      title: doc.title,
      url: null,
      fileType: doc.fileType ?? null,
      content: doc.content,
      sourceUpdatedAt: new Date(now - doc.daysAgo * DAY_MS),
      metadata: { demo: true },
      access: accessFor(doc.restrictedTo),
    });
    if (result.status === "failed") failed++;
  }
  return failed > 0 ? { status: "partial", error: `${failed} sample document${failed === 1 ? "" : "s"} could not be indexed.` } : {};
}

function initials(name: string): string {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

const MEMORY_CATEGORY: Record<DemoMemory["type"], string> = {
  decision: "decision",
  commitment: "knowledge",
  milestone: "knowledge",
  risk: "insight",
  question: "discussion",
};

/** Fill a new demo workspace: the core sources (not yet synced), memory, insights and automations. */
export async function seedDemoWorkspace(workspaceId: string, user: { id: string; name: string | null; email: string }) {
  const now = new Date();
  const d = demoDates(now);

  const sources = [];
  for (const spec of DEMO_SOURCES.filter((s) => s.core)) {
    const created = await createDemoSource(workspaceId, user.id, spec.type);
    if (created) sources.push(created);
  }

  // Memory: newest first, so the older decision can point at the one that replaced it.
  const memories = demoMemories(d);
  const ids = new Map<string, string>();
  for (const m of [...memories.filter((x) => !x.supersededBy), ...memories.filter((x) => x.supersededBy)]) {
    const row = await prisma.orgMemory.create({
      data: {
        workspaceId,
        category: MEMORY_CATEGORY[m.type],
        type: m.type,
        title: m.title,
        content: m.content,
        sourceName: m.sourceName,
        badges: [m.type],
        occurredAt: new Date(now.getTime() - m.daysAgo * DAY_MS),
        createdAt: new Date(now.getTime() - m.daysAgo * DAY_MS),
        status: m.supersededBy ? "superseded" : "active",
        supersededBy: m.supersededBy ? ids.get(m.supersededBy) ?? null : null,
        confidence: 0.9,
      },
      select: { id: true },
    });
    ids.set(m.key, row.id);
  }

  for (const i of demoInsights(d)) {
    await prisma.insight.create({
      data: {
        workspaceId,
        kind: i.kind,
        severity: i.severity,
        title: i.title,
        body: i.body,
        evidence: i.evidence.map((e) => ({ documentId: null, title: e.title, url: null, quote: e.quote })),
        fingerprint: `demo:${i.key}`,
      },
    });
  }

  const ownerName = user.name || user.email;
  for (const w of DEMO_WORKFLOWS) {
    const trigger = { type: "schedule" as const, cron: w.cron, timezone: "UTC" };
    const definition = definitionSchema.parse({ steps: w.steps, minutesSaved: w.minutesSaved });
    await prisma.workflow.create({
      data: {
        workspaceId,
        title: w.title,
        desc: w.desc,
        icon: w.icon,
        iconBg: "",
        iconCol: "",
        ...legacyTriggerColumns(trigger),
        triggerDesc: "",
        // Off: the demo runs them with "Run now", so nothing fires (or costs anything) on its own.
        status: "Draft",
        owner: initials(ownerName),
        ownerBg: "",
        ownerName,
        trigger,
        definition: definition as Prisma.InputJsonValue,
        enabled: false,
        createdById: user.id,
      },
    });
  }

  return { sources };
}

/** Remove everything the demo made (and anything added during a presentation), then seed again. */
export async function resetDemoWorkspace(workspaceId: string, user: { id: string; name: string | null; email: string }) {
  if (!(await isDemoWorkspace(workspaceId))) throw new Error("Only a demo workspace can be reset.");
  await prisma.$transaction([
    prisma.approval.deleteMany({ where: { workspaceId } }),
    prisma.workflowRun.deleteMany({ where: { workspaceId } }),
    prisma.workflow.deleteMany({ where: { workspaceId } }),
    prisma.insight.deleteMany({ where: { workspaceId } }),
    prisma.orgMemory.deleteMany({ where: { workspaceId } }),
    prisma.syncRun.deleteMany({ where: { workspaceId } }),
    prisma.document.deleteMany({ where: { workspaceId } }),
    prisma.source.deleteMany({ where: { workspaceId } }),
    prisma.notification.deleteMany({ where: { workspaceId } }),
    prisma.job.deleteMany({ where: { workspaceId, status: { in: ["queued", "failed", "dead"] } } }),
  ]);
  return seedDemoWorkspace(workspaceId, user);
}

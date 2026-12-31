/**
 * HubSpot actions (CON-19 / AI-03). Sent with a connected HubSpot source's OAuth token: the acting
 * person's own connection first, else the workspace's HubSpot connection (HubSpot app tokens act as the
 * Noviant app installed in the portal, not as one user). Notes and tasks are attributed to the acting
 * person when they are a HubSpot owner with the same email.
 *
 * Write scopes, requested at connect since this connector shipped: crm.objects.contacts.write (notes
 * and tasks are engagement objects governed by the contacts scope) and crm.objects.deals.write.
 * https://developers.hubspot.com/docs/api/crm/notes · /tasks · /deals
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { hubspotClientForSource, hubspotGrantedScopes, HubSpotApiError, HubSpotAuthError, type HubSpotClient } from "@/modules/sources/connectors/hubspot-client";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

export const HUBSPOT_WRITE_SCOPES = ["crm.objects.contacts.write", "crm.objects.deals.write"];
const SCOPE_MESSAGE = "Noviant can't write to HubSpot yet: reconnect HubSpot from Sources to grant write access.";

/** HubSpot-defined association type ids (https://developers.hubspot.com/docs/api/crm/associations). */
export const NOTE_ASSOCIATION: Record<RecordType, number> = { contact: 202, company: 190, deal: 214, ticket: 228 };
export const TASK_ASSOCIATION: Record<RecordType, number> = { contact: 204, company: 192, deal: 216, ticket: 230 };

type RecordType = "contact" | "company" | "deal" | "ticket";
const RECORD_TYPES = ["contact", "company", "deal", "ticket"] as const;

const hasWrite = (config: unknown) => {
  const granted = hubspotGrantedScopes(config);
  // Sources connected before scopes were recorded: let HubSpot decide (403 → clear message).
  return granted.length === 0 || HUBSPOT_WRITE_SCOPES.every(s => granted.includes(s));
};

export async function findHubSpotSource(workspaceId: string, preferUserId?: string) {
  const sources = await prisma.source.findMany({
    where: { workspaceId, type: "hubspot", accessToken: { not: null } },
    select: { id: true, userId: true, config: true },
    orderBy: { createdAt: "asc" },
  });
  const writable = sources.filter(s => hasWrite(s.config));
  const pick = writable.find(s => s.userId === preferUserId) ?? writable[0] ?? null;
  return { source: pick, anyConnected: sources.length > 0 };
}

export async function hubspotAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const { source, anyConnected } = await findHubSpotSource(workspaceId, actorId);
  if (source) return { available: true };
  if (!anyConnected) return { available: false, reason: "Connect HubSpot first", href: "/dashboard/sources" };
  return { available: false, reason: "Reconnect HubSpot to allow writing", href: "/dashboard/sources" };
}

async function clientFor(ctx: ActionContext): Promise<HubSpotClient> {
  const { source } = await findHubSpotSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect HubSpot from Sources first.");
  return hubspotClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HubSpotAuthError) throw new PermanentActionError(err.message);
    if (err instanceof HubSpotApiError) {
      if (err.status === 403 || err.category === "MISSING_SCOPES") throw new PermanentActionError(SCOPE_MESSAGE);
      if (err.status === 404 || err.category === "OBJECT_NOT_FOUND") throw new PermanentActionError("HubSpot couldn't find that record.");
      if (err.status === 400 || err.status === 409 || err.category === "VALIDATION_ERROR") {
        throw new PermanentActionError(`HubSpot refused the change: ${err.message.replace(/^HubSpot API \d+( \w+)?: /, "")}`);
      }
    }
    throw err;
  }
}

/** The acting person's HubSpot owner id (same email), so notes and tasks show who logged them. */
async function actorOwnerId(client: HubSpotClient, email: string): Promise<string | null> {
  try {
    const res = await client.request<{ results?: Array<{ id: string | number }> }>("GET", `/crm/v3/owners?email=${encodeURIComponent(email)}&limit=1`);
    const id = res.results?.[0]?.id;
    return id === undefined ? null : String(id);
  } catch {
    return null;
  }
}

const recordId = z.string().trim().regex(/^\d{1,20}$/, "Use the HubSpot record ID (digits).");
const recordType = z.enum(RECORD_TYPES).meta({ title: "Record type" });
const TYPE_LABEL: Record<RecordType, string> = { contact: "contact", company: "company", deal: "deal", ticket: "ticket" };

/** Request body for a note (exported for tests). */
export function notePayload(input: { recordType: RecordType; recordId: string; body: string }, ownerId: string | null, now = new Date()) {
  return {
    properties: {
      hs_timestamp: now.toISOString(),
      hs_note_body: input.body,
      ...(ownerId ? { hubspot_owner_id: ownerId } : {}),
    },
    associations: [
      { to: { id: input.recordId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: NOTE_ASSOCIATION[input.recordType] }] },
    ],
  };
}

/** Request body for a task (exported for tests). Due dates are noon UTC on the given day. */
export function taskPayload(
  input: { subject: string; body?: string; dueDate?: string; priority?: "LOW" | "MEDIUM" | "HIGH"; recordType?: RecordType; recordId?: string },
  ownerId: string | null,
  now = new Date()
) {
  const due = input.dueDate ? new Date(`${input.dueDate}T12:00:00.000Z`) : now;
  return {
    properties: {
      hs_timestamp: due.toISOString(),
      hs_task_subject: input.subject,
      hs_task_status: "NOT_STARTED",
      hs_task_type: "TODO",
      ...(input.body ? { hs_task_body: input.body } : {}),
      ...(input.priority ? { hs_task_priority: input.priority } : {}),
      ...(ownerId ? { hubspot_owner_id: ownerId } : {}),
    },
    ...(input.recordType && input.recordId
      ? { associations: [{ to: { id: input.recordId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: TASK_ASSOCIATION[input.recordType] }] }] }
      : {}),
  };
}

const createNote = defineAction({
  type: "hubspot.create_note",
  provider: "hubspot",
  label: "Add a HubSpot note",
  description: "Log a note on a HubSpot contact, company, deal or ticket.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    recordType,
    recordId: recordId.meta({ title: "Record ID" }),
    body: z.string().trim().min(1, "Write the note.").max(65_000).meta({ title: "Note", widget: "textarea" }),
  }),
  summarize: i => `Add a note to HubSpot ${TYPE_LABEL[i.recordType]} ${i.recordId}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: hubspotAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const owner = await actorOwnerId(client, ctx.actor.email);
      const note = await client.request<{ id: string }>("POST", "/crm/v3/objects/notes", notePayload(i, owner));
      return { noteId: String(note.id), recordType: i.recordType, recordId: i.recordId };
    }),
});

const createTask = defineAction({
  type: "hubspot.create_task",
  provider: "hubspot",
  label: "Create a HubSpot task",
  description: "Create a to-do task in HubSpot, optionally on a contact, company, deal or ticket.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z
    .object({
      subject: z.string().trim().min(1, "Give the task a subject.").max(500).meta({ title: "Subject" }),
      body: z.string().trim().max(65_000).optional().meta({ title: "Notes", widget: "textarea" }),
      dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional().meta({ title: "Due date", description: "YYYY-MM-DD" }),
      priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional().meta({ title: "Priority" }),
      recordType: recordType.optional(),
      recordId: recordId.optional().meta({ title: "Record ID" }),
    })
    .refine(v => Boolean(v.recordType) === Boolean(v.recordId), { message: "Give both the record type and the record ID, or neither.", path: ["recordId"] }),
  summarize: i =>
    `Create a HubSpot task “${i.subject.slice(0, 140)}”${i.dueDate ? ` due ${i.dueDate}` : ""}${i.recordType && i.recordId ? ` on ${TYPE_LABEL[i.recordType]} ${i.recordId}` : ""}`,
  availability: hubspotAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const owner = await actorOwnerId(client, ctx.actor.email);
      const task = await client.request<{ id: string }>("POST", "/crm/v3/objects/tasks", taskPayload(i, owner));
      return { taskId: String(task.id), ...(i.recordId ? { recordType: i.recordType, recordId: i.recordId } : {}) };
    }),
});

interface PipelineStages {
  id: string;
  label: string;
  stages: Array<{ id: string; label: string }>;
}

/** Stage id for `stage` (an id or a label, any case) in the deal's pipeline. */
export function resolveDealStage(pipeline: PipelineStages, stage: string): { id: string; label: string } | null {
  const want = stage.trim().toLowerCase();
  return pipeline.stages.find(s => s.id.toLowerCase() === want) ?? pipeline.stages.find(s => s.label.trim().toLowerCase() === want) ?? null;
}

const updateDealStage = defineAction({
  type: "hubspot.update_deal_stage",
  provider: "hubspot",
  label: "Move a HubSpot deal to a stage",
  description: "Change a HubSpot deal's stage (by stage name or ID, within the deal's pipeline).",
  external: true,
  requiresApproval: true,
  // Sets a value: running it twice has the same effect as once.
  idempotent: true,
  askable: true,
  input: z.object({
    dealId: recordId.meta({ title: "Deal ID" }),
    stage: z.string().trim().min(1, "Pick a stage.").max(100).meta({ title: "Stage", description: "Stage name (e.g. Contract sent) or ID" }),
  }),
  summarize: i => `Move HubSpot deal ${i.dealId} to stage “${i.stage}”`,
  availability: hubspotAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const deal = await client.request<{ id: string; properties: { pipeline?: string; dealstage?: string; dealname?: string } }>(
        "GET",
        `/crm/v3/objects/deals/${encodeURIComponent(i.dealId)}?properties=pipeline,dealstage,dealname`
      );
      const pipelineId = deal.properties?.pipeline || "default";
      const pipeline = await client.request<PipelineStages>("GET", `/crm/v3/pipelines/deals/${encodeURIComponent(pipelineId)}`);
      const stage = resolveDealStage(pipeline, i.stage);
      if (!stage) {
        const options = pipeline.stages.map(s => s.label).join(", ");
        throw new PermanentActionError(`The ${pipeline.label} pipeline has no stage “${i.stage}”. Stages: ${options}.`);
      }
      await client.request("PATCH", `/crm/v3/objects/deals/${encodeURIComponent(i.dealId)}`, { properties: { dealstage: stage.id } });
      return { dealId: i.dealId, dealName: deal.properties?.dealname ?? null, from: deal.properties?.dealstage ?? null, stageId: stage.id, stage: stage.label };
    }),
});

export const hubspotActions: AnyActionDefinition[] = [createNote, createTask, updateDealStage];

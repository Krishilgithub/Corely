/**
 * Salesforce actions (CON-19 / AI-03), sent with the ACTING person's own Salesforce connection:
 * Salesforce OAuth tokens act as the user who connected, so a task or call is always created as the
 * person who approved/owns the workflow, with their profile's permissions. The `api` scope (requested
 * at connect) covers both reading and these writes.
 * https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_sobject_create.htm
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  salesforceClientForSource,
  SalesforceApiError,
  SalesforceAuthError,
  type SalesforceClient,
} from "@/modules/sources/connectors/salesforce-client";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

export const SALESFORCE_WRITE_SCOPES = ["api"];

async function findSalesforceSource(workspaceId: string, userId: string) {
  return prisma.source.findFirst({
    where: { workspaceId, userId, type: "salesforce", accessToken: { not: null } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function salesforceAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const source = await findSalesforceSource(workspaceId, actorId);
  return source ? { available: true } : { available: false, reason: "Connect Salesforce first (your own account)", href: "/dashboard/sources" };
}

async function clientFor(ctx: ActionContext): Promise<SalesforceClient> {
  const source = await findSalesforceSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect your Salesforce account from Sources first: records are written as you.");
  return salesforceClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SalesforceAuthError) throw new PermanentActionError(err.message);
    if (err instanceof SalesforceApiError) {
      if (err.errorCode === "REQUEST_LIMIT_EXCEEDED") throw new PermanentActionError(err.message);
      if (err.status === 404 || err.errorCode === "NOT_FOUND" || err.errorCode === "INVALID_CROSS_REFERENCE_KEY" || err.errorCode === "MALFORMED_ID") {
        throw new PermanentActionError("Salesforce couldn't find that record.");
      }
      if (err.status === 403 || err.errorCode === "INSUFFICIENT_ACCESS" || err.errorCode === "INSUFFICIENT_ACCESS_OR_READONLY") {
        throw new PermanentActionError("Your Salesforce user isn't allowed to make this change.");
      }
      if (err.status === 400) throw new PermanentActionError(`Salesforce refused the change: ${err.message.replace(/^Salesforce API 400 ?/, "")}`);
    }
    throw err;
  }
}

const SF_ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;
const recordId = z.string().trim().regex(SF_ID, "Use a Salesforce record ID (15 or 18 characters).");
const dateOnly = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

/** Contacts (003) and leads (00Q) are the task's "Who"; anything else (account, opportunity, case…) its "What". */
export function relationFields(id: string | undefined): { WhoId?: string; WhatId?: string } {
  if (!id) return {};
  return /^(003|00Q)/.test(id) ? { WhoId: id } : { WhatId: id };
}

/** Request body for salesforce.create_task (exported for tests). */
export function taskBody(i: { subject: string; description?: string; dueDate?: string; priority?: string; relatedTo?: string }) {
  return {
    Subject: i.subject,
    Status: "Not Started",
    Priority: i.priority ?? "Normal",
    ...(i.dueDate ? { ActivityDate: i.dueDate } : {}),
    ...(i.description ? { Description: i.description } : {}),
    ...relationFields(i.relatedTo),
  };
}

/** Request body for salesforce.log_call (exported for tests). */
export function callBody(
  i: { subject: string; notes?: string; callType?: "Inbound" | "Outbound" | "Internal"; durationMinutes?: number; result?: string; relatedTo?: string },
  today = new Date()
) {
  return {
    Subject: i.subject,
    TaskSubtype: "Call",
    Type: "Call",
    Status: "Completed",
    ActivityDate: today.toISOString().slice(0, 10),
    ...(i.notes ? { Description: i.notes } : {}),
    ...(i.callType ? { CallType: i.callType } : {}),
    ...(i.durationMinutes !== undefined ? { CallDurationInSeconds: Math.round(i.durationMinutes * 60) } : {}),
    ...(i.result ? { CallDisposition: i.result } : {}),
    ...relationFields(i.relatedTo),
  };
}

async function createTaskRecord(client: SalesforceClient, body: Record<string, unknown>) {
  const res = await client.request<{ id?: string; success?: boolean }>("POST", `${client.base}/sobjects/Task`, body);
  if (!res.id) throw new PermanentActionError("Salesforce didn't create the task.");
  return { taskId: res.id, url: `${client.instanceUrl()}/lightning/r/Task/${res.id}/view` };
}

const createTask = defineAction({
  type: "salesforce.create_task",
  provider: "salesforce",
  label: "Create a Salesforce task",
  description: "Create a task in Salesforce as the acting person, optionally on a record (account, opportunity, contact, lead, case…).",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    subject: z.string().trim().min(1, "Give the task a subject.").max(255).meta({ title: "Subject" }),
    description: z.string().trim().max(32_000).optional().meta({ title: "Comments", widget: "textarea" }),
    dueDate: dateOnly.optional().meta({ title: "Due date", description: "YYYY-MM-DD" }),
    priority: z.enum(["High", "Normal", "Low"]).optional().meta({ title: "Priority" }),
    relatedTo: recordId.optional().meta({ title: "Related record ID", description: "Account, opportunity, case, contact or lead ID" }),
  }),
  summarize: i => `Create a Salesforce task “${i.subject.slice(0, 140)}”${i.dueDate ? ` due ${i.dueDate}` : ""}${i.relatedTo ? ` on record ${i.relatedTo}` : ""}`,
  availability: salesforceAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      return createTaskRecord(client, taskBody(i));
    }),
});

const logCall = defineAction({
  type: "salesforce.log_call",
  provider: "salesforce",
  label: "Log a call in Salesforce",
  description: "Log a completed call (a Task with subtype Call) as the acting person, optionally on a record.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    subject: z.string().trim().min(1, "Give the call a subject.").max(255).meta({ title: "Subject" }),
    notes: z.string().trim().max(32_000).optional().meta({ title: "Call notes", widget: "textarea" }),
    callType: z.enum(["Inbound", "Outbound", "Internal"]).optional().meta({ title: "Call type" }),
    durationMinutes: z.coerce.number().min(0).max(1440).optional().meta({ title: "Duration (minutes)" }),
    result: z.string().trim().max(255).optional().meta({ title: "Call result" }),
    relatedTo: recordId.optional().meta({ title: "Related record ID", description: "Account, opportunity, case, contact or lead ID" }),
  }),
  summarize: i => `Log a Salesforce call “${i.subject.slice(0, 140)}”${i.relatedTo ? ` on record ${i.relatedTo}` : ""}`,
  availability: salesforceAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      return createTaskRecord(client, callBody(i));
    }),
});

interface PicklistValue {
  value: string;
  label: string;
  active: boolean;
}

/** The active StageName value matching `stage` (value or label, any case). */
export function resolveOpportunityStage(values: PicklistValue[], stage: string): string | null {
  const want = stage.trim().toLowerCase();
  const active = values.filter(v => v.active);
  return (active.find(v => v.value.toLowerCase() === want) ?? active.find(v => v.label.toLowerCase() === want))?.value ?? null;
}

const updateOpportunityStage = defineAction({
  type: "salesforce.update_opportunity_stage",
  provider: "salesforce",
  label: "Move a Salesforce opportunity to a stage",
  description: "Change an opportunity's stage, as the acting person. The stage must be one of the org's active stages.",
  external: true,
  requiresApproval: true,
  // Sets a value: running it twice has the same effect as once.
  idempotent: true,
  askable: true,
  input: z.object({
    opportunityId: recordId.refine(v => v.startsWith("006"), "That is not an opportunity ID (they start with 006).").meta({ title: "Opportunity ID" }),
    stage: z.string().trim().min(1, "Pick a stage.").max(255).meta({ title: "Stage", description: "e.g. Negotiation/Review" }),
  }),
  summarize: i => `Move Salesforce opportunity ${i.opportunityId} to stage “${i.stage}”`,
  availability: salesforceAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const describe = await client.request<{ fields: Array<{ name: string; picklistValues?: PicklistValue[] }> }>("GET", `${client.base}/sobjects/Opportunity/describe`);
      const values = describe.fields.find(f => f.name === "StageName")?.picklistValues ?? [];
      const stage = resolveOpportunityStage(values, i.stage);
      if (!stage) {
        throw new PermanentActionError(`Salesforce has no active stage “${i.stage}”. Stages: ${values.filter(v => v.active).map(v => v.label).join(", ")}.`);
      }
      const before = await client.request<{ Name?: string; StageName?: string }>(
        "GET",
        `${client.base}/sobjects/Opportunity/${encodeURIComponent(i.opportunityId)}?fields=Name,StageName`
      );
      await client.request("PATCH", `${client.base}/sobjects/Opportunity/${encodeURIComponent(i.opportunityId)}`, { StageName: stage });
      return { opportunityId: i.opportunityId, name: before.Name ?? null, from: before.StageName ?? null, stage };
    }),
});

export const salesforceActions: AnyActionDefinition[] = [createTask, logCall, updateOpportunityStage];

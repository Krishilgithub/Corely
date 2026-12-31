/**
 * Actions inside Noviant: answer, summarise, record memory, notify, start a workflow, and the
 * `condition` control step. None of them acts in an outside tool, so none needs approval by default.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { createNotification } from "@/lib/notifications";
import { emitEvent } from "@/lib/events";
import { Permissions, WorkflowPermissions } from "@/lib/rbac";
import { answerAsActor, summarizeChangesAsActor } from "@/lib/workflows/llm";
import { CONDITION_OPERATORS, CONDITION_LABELS, compareValues, stringify } from "@/lib/workflows/template";
import { actorCan } from "../actor";
import { defineAction, PermanentActionError, type AnyActionDefinition } from "../types";

const MEMORY_CATEGORIES = ["decision", "discussion", "document", "insight", "knowledge"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ask = defineAction({
  type: "corely.ask",
  provider: "corely",
  label: "Ask Noviant",
  description: "Answer a question from the sources the workflow owner can read. Output: answer, sources.",
  external: false,
  requiresApproval: false,
  input: z.object({
    question: z.string().trim().min(3).max(2000).meta({ title: "Question", description: "You can use {{ trigger.* }} and earlier steps.", widget: "textarea" }),
    sourceTypes: z
      .array(z.string().trim().min(1).max(40))
      .max(10)
      .optional()
      .meta({ title: "Only these tools", description: "e.g. slack, linear, notion. Leave empty to search everything." }),
  }),
  summarize: (i) => `Answer "${i.question.slice(0, 120)}" from the owner's sources`,
  run: async (ctx, i) => answerAsActor({ workspaceId: ctx.workspaceId, actor: ctx.actor, question: i.question, sourceTypes: i.sourceTypes, signal: ctx.signal }),
});

const summarize = defineAction({
  type: "corely.summarize",
  provider: "corely",
  label: "Summarise changed documents",
  description: "Summarise the documents a source sync added or changed (use with the “A source finished syncing” trigger). Output: summary, documentCount, documents.",
  external: false,
  requiresApproval: false,
  input: z.object({
    sourceId: z.string().trim().regex(UUID, "Pick a source or use {{ trigger.sourceId }}.").meta({ title: "Source", description: "Defaults to the synced source: {{ trigger.sourceId }}" }),
    since: z
      .string()
      .trim()
      .optional()
      .meta({ title: "Changed since", description: "ISO time. Defaults to the sync start: {{ trigger.startedAt }}" }),
    maxDocuments: z.coerce.number().int().min(1).max(30).default(15).meta({ title: "Most documents to read" }),
    instructions: z.string().trim().max(1000).optional().meta({ title: "Extra instructions", widget: "textarea" }),
  }),
  summarize: (i) => `Summarise up to ${i.maxDocuments} changed documents in a source`,
  run: async (ctx, i) => {
    const since = i.since ? new Date(i.since) : new Date(Date.now() - 24 * 3600_000);
    if (Number.isNaN(since.getTime())) throw new PermanentActionError("“Changed since” isn't a valid time.");
    return summarizeChangesAsActor({
      workspaceId: ctx.workspaceId,
      actor: ctx.actor,
      sourceId: i.sourceId,
      since,
      maxDocuments: i.maxDocuments,
      instructions: i.instructions,
      signal: ctx.signal,
    });
  },
});

const createMemory = defineAction({
  type: "corely.create_memory",
  provider: "corely",
  label: "Record a memory",
  description: "Save a decision, fact or note to the organisation's memory, authored by the workflow owner.",
  external: false,
  requiresApproval: false,
  askable: true,
  input: z.object({
    title: z.string().trim().min(1).max(200).meta({ title: "Title" }),
    content: z.string().trim().min(1).max(10_000).meta({ title: "Content", widget: "textarea" }),
    category: z.enum(MEMORY_CATEGORIES).default("knowledge").meta({ title: "Category" }),
    visibility: z.enum(["workspace", "private"]).default("workspace").meta({ title: "Who can see it" }),
    projectId: z.string().trim().regex(UUID).optional().meta({ title: "Project" }),
  }),
  summarize: (i) => `Record a ${i.visibility === "private" ? "private " : ""}${i.category} memory: “${i.title.slice(0, 120)}”`,
  run: async (ctx, i) => {
    if (!actorCan(ctx.actor, Permissions.MEMORY_WRITE)) throw new PermanentActionError("You need the memory:write permission to record memories.");
    if (i.projectId) {
      const project = await prisma.project.findFirst({ where: { id: i.projectId, workspaceId: ctx.workspaceId }, select: { id: true } });
      if (!project) throw new PermanentActionError("That project doesn't exist in this workspace.");
    }
    const memory = await prisma.orgMemory.create({
      data: {
        workspaceId: ctx.workspaceId,
        category: i.category,
        title: i.title,
        content: i.content,
        badges: ctx.runId ? ["workflow"] : ["ask"],
        sourceName: ctx.runId ? "Workflow" : "Ask Noviant",
        authorId: ctx.actor.id,
        visibility: i.visibility,
        projectId: i.projectId ?? null,
        status: "active",
      },
      select: { id: true },
    });
    await emitEvent(
      "memory.created",
      { memoryId: memory.id, category: i.category, projectId: i.projectId ?? null, ...(ctx.workflowId ? { _workflow: { workflowId: ctx.workflowId, runId: ctx.runId } } : {}) },
      { workspaceId: ctx.workspaceId }
    );
    return { memoryId: memory.id, title: i.title };
  },
});

const notify = defineAction({
  type: "corely.notify",
  provider: "corely",
  label: "Send an in-app notification",
  description: "Notify the workflow owner, or everyone in the workspace, inside Noviant.",
  external: false,
  requiresApproval: false,
  input: z.object({
    title: z.string().trim().min(1).max(150).meta({ title: "Title" }),
    message: z.string().trim().min(1).max(2000).meta({ title: "Message", widget: "textarea" }),
    to: z.enum(["owner", "workspace"]).default("owner").meta({ title: "Who" }),
    link: z
      .string()
      .trim()
      .regex(/^\/dashboard(\/[\w\-./?=&%]*)?$/, "Links must point inside Noviant (start with /dashboard).")
      .optional()
      .meta({ title: "Link", description: "A Noviant page, e.g. /dashboard/insights" }),
  }),
  summarize: (i) => `Notify ${i.to === "workspace" ? "everyone in the workspace" : "the workflow owner"}: “${i.title.slice(0, 100)}”`,
  run: async (ctx, i) => {
    const n = await createNotification({
      workspaceId: ctx.workspaceId,
      userId: i.to === "owner" ? ctx.actor.id : undefined,
      title: i.title,
      message: i.message,
      iconType: "Bell",
      link: i.link,
    });
    if (!n) throw new Error("Couldn't save the notification");
    return { notificationId: n.id };
  },
});

const startWorkflow = defineAction({
  type: "corely.start_workflow",
  provider: "corely",
  label: "Start a workflow",
  description: "Start another enabled workflow by hand, with optional input values.",
  external: false,
  requiresApproval: false,
  askable: true,
  input: z.object({
    workflowId: z.string().trim().regex(UUID, "Pick a workflow.").meta({ title: "Workflow" }),
    workflowTitle: z.string().trim().max(120).optional().meta({ title: "Workflow name (shown on approval cards)" }),
    input: z.record(z.string(), z.string().max(2000)).optional().meta({ title: "Input values" }),
  }),
  summarize: (i) => (i.workflowTitle ? `Start the workflow “${i.workflowTitle}”` : `Start a workflow`),
  run: async (ctx, i) => {
    if (!actorCan(ctx.actor, WorkflowPermissions.RUN)) throw new PermanentActionError("You need the workflows:run permission to start workflows.");
    if (ctx.workflowId && i.workflowId === ctx.workflowId) throw new PermanentActionError("A workflow can't start itself.");
    const target = await prisma.workflow.findFirst({ where: { id: i.workflowId, workspaceId: ctx.workspaceId }, select: { enabled: true } });
    if (!target) throw new PermanentActionError("That workflow doesn't exist in this workspace.");
    if (!target.enabled) throw new PermanentActionError("That workflow is turned off.");
    const { startRun } = await import("@/lib/workflows/engine");
    const run = await startRun({
      workspaceId: ctx.workspaceId,
      workflowId: i.workflowId,
      trigger: ctx.runId ? "workflow" : "chat",
      input: { ...(i.input ?? {}), ...(ctx.runId ? { _workflow: { workflowId: ctx.workflowId, runId: ctx.runId } } : {}) },
      createdById: ctx.actor.id,
    });
    return { runId: run.id, workflowId: i.workflowId, status: run.status };
  },
});

const condition = defineAction({
  type: "condition",
  provider: "corely",
  label: "Condition (if / else)",
  description: "Compare two values. Later steps can run only when it is true, or only when it is false.",
  external: false,
  requiresApproval: false,
  input: z.object({
    left: z.unknown().meta({ title: "Value", description: "Usually a template, e.g. {{ trigger.added }}", widget: "text" }),
    operator: z.enum(CONDITION_OPERATORS).meta({ title: "Test", labels: CONDITION_LABELS }),
    right: z.unknown().optional().meta({ title: "Compared with", widget: "text" }),
    stopIfFalse: z.boolean().default(false).meta({ title: "Stop the run when false" }),
  }),
  summarize: (i) => `Check whether “${stringify(i.left).slice(0, 60)}” ${CONDITION_LABELS[i.operator]} “${stringify(i.right).slice(0, 60)}”`,
  run: async (_ctx, i) => ({ result: compareValues(i.left, i.operator, i.right), stop: i.stopIfFalse }),
});

export const corelyActions: AnyActionDefinition[] = [ask, summarize, createMemory, notify, startWorkflow, condition];

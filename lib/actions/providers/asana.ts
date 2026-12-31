/**
 * Asana actions, sent with the ACTING person's own Asana connection (Asana OAuth tokens act as the user
 * who connected), so a task or comment is always created as the person who approved/owns the workflow.
 * Writes need the app's "Full permissions" (`default` scope, requested by app/api/sources/asana/connect);
 * a connection made with read-only granular scopes must reconnect. Every action needs an approval.
 * https://developers.asana.com/reference/rest-api-reference
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  ASANA_OAUTH,
  ProviderHttpError,
  ProviderReconnectError,
  errorSummary,
  providerClientForSource,
  type ProviderClient,
} from "@/modules/sources/connectors/asana-dropbox-box-oauth";
import { asanaUrl } from "@/modules/sources/connectors/asana";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

const SCOPE_MESSAGE = "Noviant can't write to Asana yet: reconnect Asana from Sources to grant write access.";
const GID = /^\d{1,32}$/;

async function findAsanaSource(workspaceId: string, userId: string) {
  return prisma.source.findFirst({
    where: { workspaceId, userId, type: "asana", accessToken: { not: null } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function asanaAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const source = await findAsanaSource(workspaceId, actorId);
  return source ? { available: true } : { available: false, reason: "Connect Asana first (your own account)", href: "/dashboard/sources" };
}

async function clientFor(ctx: ActionContext): Promise<ProviderClient> {
  const source = await findAsanaSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect your Asana account from Sources first: tasks are created as you.");
  return providerClientForSource(ASANA_OAUTH, source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
}

/** Map Asana's auth/scope/validation errors to clear, permanent messages. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ProviderReconnectError) throw new PermanentActionError(err.message);
    if (err instanceof ProviderHttpError) {
      if (err.status === 403) throw new PermanentActionError(SCOPE_MESSAGE);
      if (err.status === 404) throw new PermanentActionError("Asana couldn't find that task or project (or you can't see it).");
      if (err.status === 400 || err.status === 422) throw new PermanentActionError(`Asana: ${errorSummary(err.body) || "the request was refused"}`);
    }
    throw err;
  }
}

/** A task gid, or the gid at the end of an Asana task link (https://app.asana.com/0/<project>/<task>[/f]). */
export function parseAsanaTaskRef(ref: string): string | null {
  const value = ref.trim();
  if (GID.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hostname !== "app.asana.com") return null;
  const parts = url.pathname.split("/").filter(p => p && p !== "f");
  const taskIdx = parts.lastIndexOf("task");
  const gid = taskIdx >= 0 ? parts[taskIdx + 1] : parts[parts.length - 1];
  return gid && GID.test(gid) ? gid : null;
}

const taskRef = z
  .string()
  .trim()
  .min(1, "Pick a task.")
  .max(300)
  .refine(v => parseAsanaTaskRef(v) !== null, "Use the task's link or ID.")
  .meta({ title: "Task", description: "Asana task link or ID" });

async function resolveProject(client: ProviderClient, project: string): Promise<{ gid: string; name: string }> {
  if (GID.test(project)) {
    const res = await client.json<{ data: { gid: string; name: string } }>(asanaUrl(`/projects/${project}`, { opt_fields: "name" }));
    return res.data;
  }
  const me = await client.json<{ data: { workspaces?: Array<{ gid: string }> } }>(asanaUrl("/users/me", { opt_fields: "workspaces" }));
  const matches: Array<{ gid: string; name: string }> = [];
  for (const ws of me.data.workspaces ?? []) {
    const found = await client.json<{ data: Array<{ gid: string; name: string }> }>(
      asanaUrl(`/workspaces/${ws.gid}/typeahead`, { resource_type: "project", query: project, count: 20, opt_fields: "name" })
    );
    matches.push(...found.data.filter(p => p.name.trim().toLowerCase() === project.trim().toLowerCase()));
  }
  if (matches.length === 0) throw new PermanentActionError(`Asana has no project named "${project}" that you can see.`);
  if (matches.length > 1) throw new PermanentActionError(`Several Asana projects are named "${project}": use the project's ID instead.`);
  return matches[0];
}

const createTask = defineAction({
  type: "asana.create_task",
  provider: "asana",
  label: "Create an Asana task",
  description: "Create a task in an Asana project, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    project: z.string().trim().min(1, "Pick a project.").max(200).meta({ title: "Project", description: "Project name or ID" }),
    name: z.string().trim().min(1, "Give the task a name.").max(1024).meta({ title: "Task name" }),
    notes: z.string().trim().max(20_000).optional().meta({ title: "Description", widget: "textarea" }),
    assignee: z
      .string()
      .trim()
      .max(320)
      .refine(v => v === "me" || GID.test(v) || /^[^@\s]+@[^@\s]+$/.test(v), "Use an email, a user ID or \"me\".")
      .optional()
      .meta({ title: "Assignee", description: "Email, user ID or \"me\"" }),
    due_on: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31.")
      .optional()
      .meta({ title: "Due date", description: "YYYY-MM-DD" }),
  }),
  summarize: i =>
    `Create an Asana task in ${i.project}: “${i.name.slice(0, 140)}”${i.assignee ? ` for ${i.assignee}` : ""}${i.due_on ? `, due ${i.due_on}` : ""}`,
  availability: asanaAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const project = await resolveProject(client, i.project);
      const res = await client.json<{ data: { gid: string; name: string; permalink_url?: string } }>(asanaUrl("/tasks", { opt_fields: "name,permalink_url" }), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          data: {
            name: i.name,
            projects: [project.gid],
            ...(i.notes ? { notes: i.notes } : {}),
            ...(i.assignee ? { assignee: i.assignee } : {}),
            ...(i.due_on ? { due_on: i.due_on } : {}),
          },
        }),
      });
      return { taskGid: res.data.gid, name: res.data.name, url: res.data.permalink_url ?? null, project: project.name };
    }),
});

const addComment = defineAction({
  type: "asana.add_comment",
  provider: "asana",
  label: "Comment on an Asana task",
  description: "Add a comment to an Asana task, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    task: taskRef,
    text: z.string().trim().min(1, "Write the comment.").max(20_000).meta({ title: "Comment", widget: "textarea" }),
  }),
  summarize: i => `Comment on Asana task ${parseAsanaTaskRef(i.task) ?? i.task}: “${i.text.slice(0, 140)}${i.text.length > 140 ? "…" : ""}”`,
  availability: asanaAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const gid = parseAsanaTaskRef(i.task)!;
      const res = await client.json<{ data: { gid: string; created_at?: string } }>(asanaUrl(`/tasks/${gid}/stories`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ data: { text: i.text } }),
      });
      return { storyGid: res.data.gid, taskGid: gid };
    }),
});

const completeTask = defineAction({
  type: "asana.complete_task",
  provider: "asana",
  label: "Complete an Asana task",
  description: "Mark an Asana task complete (or reopen it), as the acting person.",
  external: true,
  requiresApproval: true,
  // Sets a value: running it twice has the same effect as once.
  idempotent: true,
  askable: true,
  input: z.object({
    task: taskRef,
    completed: z.boolean().default(true).meta({ title: "Mark complete", description: "Off reopens the task" }),
  }),
  summarize: i => `${i.completed === false ? "Reopen" : "Complete"} Asana task ${parseAsanaTaskRef(i.task) ?? i.task}`,
  availability: asanaAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const client = await clientFor(ctx);
      const gid = parseAsanaTaskRef(i.task)!;
      const res = await client.json<{ data: { gid: string; name: string; completed: boolean; permalink_url?: string } }>(
        asanaUrl(`/tasks/${gid}`, { opt_fields: "name,completed,permalink_url" }),
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ data: { completed: i.completed !== false } }),
        }
      );
      return { taskGid: res.data.gid, name: res.data.name, completed: res.data.completed, url: res.data.permalink_url ?? null };
    }),
});

export const asanaActions: AnyActionDefinition[] = [createTask, addComment, completeTask];

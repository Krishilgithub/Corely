/**
 * Zendesk actions, sent with the ACTING person's own Zendesk connection (Zendesk OAuth tokens act as
 * the agent who connected), so comments and tickets are attributed to the person who approved/owns
 * the workflow, with their Zendesk role's permissions. Needs the `write` scope, requested by
 * app/api/sources/zendesk/connect. https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import { zendeskClientForSource, ZendeskAuthError, type ZendeskClient } from "@/modules/sources/connectors/zendesk-client";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

export const ZENDESK_WRITE_SCOPES = ["write"];
export const ZENDESK_STATUSES = ["open", "pending", "hold", "solved"] as const;
export const ZENDESK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

async function findZendeskSource(workspaceId: string, userId: string) {
  return prisma.source.findFirst({
    where: { workspaceId, userId, type: "zendesk", accessToken: { not: null } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function zendeskAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const source = await findZendeskSource(workspaceId, actorId);
  return source ? { available: true } : { available: false, reason: "Connect Zendesk first (your own account)", href: "/dashboard/sources" };
}

async function clientFor(ctx: ActionContext): Promise<ZendeskClient> {
  const source = await findZendeskSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect your Zendesk account from Sources first: changes are made as you.");
  try {
    return await zendeskClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
  } catch (err) {
    if (err instanceof ZendeskAuthError) throw new PermanentActionError(err.message);
    throw err;
  }
}

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ZendeskAuthError) throw new PermanentActionError(err.message);
    if (err instanceof HttpError) {
      if (err.status === 403) throw new PermanentActionError(`Your Zendesk role can't ${what}, or the connection lacks write access: reconnect Zendesk from Sources.`);
      if (err.status === 404) throw new PermanentActionError("Zendesk couldn't find that ticket.");
      if (err.status === 422 || err.status === 400) throw new PermanentActionError(err.message.replace(/^Zendesk API HTTP \d+:?\s*/, "Zendesk: ") || "Zendesk rejected the request.");
    }
    throw err;
  }
}

const ticketId = z.coerce
  .number({ message: "Use the ticket number, e.g. 1234." })
  .int()
  .positive("Use the ticket number, e.g. 1234.")
  .max(Number.MAX_SAFE_INTEGER)
  .meta({ title: "Ticket", description: "Ticket number, e.g. 1234" });

const ticketUrl = (client: ZendeskClient, id: number) => `${client.base}/agent/tickets/${id}`;

const addComment = defineAction({
  type: "zendesk.add_comment",
  provider: "zendesk",
  label: "Comment on a Zendesk ticket",
  description: "Add an internal note or a public reply to a Zendesk ticket, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    ticketId,
    body: z.string().trim().min(1, "Write the comment.").max(30_000).meta({ title: "Comment", widget: "textarea" }),
    visibility: z
      .enum(["internal", "public"])
      .default("internal")
      .meta({ title: "Visibility", description: "internal = note for agents only; public = reply the requester receives", labels: { internal: "Internal note", public: "Public reply" } }),
  }),
  summarize: (i) =>
    `${i.visibility === "public" ? "Reply publicly on" : "Add an internal note to"} Zendesk ticket #${i.ticketId}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: zendeskAvailability,
  run: async (ctx, i) =>
    guarded("comment on this ticket", async () => {
      const client = await clientFor(ctx);
      const data = await client.put<{ ticket?: { id: number; status?: string }; audit?: { id?: number } }>(`/api/v2/tickets/${i.ticketId}.json`, {
        ticket: { comment: { body: i.body, public: i.visibility === "public" } },
      });
      return { ticketId: data.ticket?.id ?? i.ticketId, visibility: i.visibility, auditId: data.audit?.id ?? null, url: ticketUrl(client, i.ticketId) };
    }),
});

const createTicket = defineAction({
  type: "zendesk.create_ticket",
  provider: "zendesk",
  label: "Create a Zendesk ticket",
  description: "Open a new Zendesk ticket, as the acting person.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    subject: z
      .string()
      .trim()
      .min(1, "Give the ticket a subject.")
      .max(250)
      .refine((s) => !/[\r\n]/.test(s), "The subject must be one line.")
      .meta({ title: "Subject" }),
    body: z.string().trim().min(1, "Describe the request.").max(30_000).meta({ title: "Description", widget: "textarea" }),
    requesterEmail: z.string().trim().toLowerCase().email("Use a valid email address.").max(254).optional().meta({ title: "Requester email", description: "Leave empty to file it as yourself" }),
    priority: z.enum(ZENDESK_PRIORITIES).optional().meta({ title: "Priority" }),
    tags: z
      .string()
      .trim()
      .max(500)
      .regex(/^[\w\-:, ]*$/, "Tags are letters, numbers, - _ : separated by commas.")
      .optional()
      .meta({ title: "Tags", description: "Comma-separated" }),
  }),
  summarize: (i) => `Create a Zendesk ticket “${i.subject.slice(0, 140)}”${i.requesterEmail ? ` for ${i.requesterEmail}` : ""}${i.priority ? ` (${i.priority} priority)` : ""}`,
  availability: zendeskAvailability,
  run: async (ctx, i) =>
    guarded("create tickets", async () => {
      const client = await clientFor(ctx);
      const tags = (i.tags ?? "")
        .split(",")
        .map((t) => t.trim().replace(/\s+/g, "_"))
        .filter(Boolean);
      const data = await client.post<{ ticket?: { id: number; status?: string } }>("/api/v2/tickets.json", {
        ticket: {
          subject: i.subject,
          comment: { body: i.body },
          ...(i.requesterEmail ? { requester: { email: i.requesterEmail, name: i.requesterEmail.split("@")[0] } } : {}),
          ...(i.priority ? { priority: i.priority } : {}),
          ...(tags.length ? { tags } : {}),
        },
      }, ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey.slice(0, 255) } : undefined);
      if (!data.ticket?.id) throw new PermanentActionError("Zendesk didn't create the ticket.");
      return { ticketId: data.ticket.id, status: data.ticket.status ?? "new", url: ticketUrl(client, data.ticket.id) };
    }),
});

const updateStatus = defineAction({
  type: "zendesk.update_status",
  provider: "zendesk",
  label: "Change a Zendesk ticket's status",
  description: "Set a Zendesk ticket to open, pending, on-hold or solved, as the acting person.",
  external: true,
  requiresApproval: true,
  // Sets a value: running it twice has the same effect as once.
  idempotent: true,
  askable: true,
  input: z.object({
    ticketId,
    status: z.enum(ZENDESK_STATUSES).meta({ title: "Status", labels: { open: "Open", pending: "Pending", hold: "On-hold", solved: "Solved" } }),
  }),
  summarize: (i) => `Set Zendesk ticket #${i.ticketId} to ${i.status === "hold" ? "on-hold" : i.status}`,
  availability: zendeskAvailability,
  run: async (ctx, i) =>
    guarded("change this ticket's status", async () => {
      const client = await clientFor(ctx);
      const data = await client.put<{ ticket?: { id: number; status?: string } }>(`/api/v2/tickets/${i.ticketId}.json`, { ticket: { status: i.status } });
      return { ticketId: data.ticket?.id ?? i.ticketId, status: data.ticket?.status ?? i.status, url: ticketUrl(client, i.ticketId) };
    }),
});

export const zendeskActions: AnyActionDefinition[] = [addComment, createTicket, updateStatus];

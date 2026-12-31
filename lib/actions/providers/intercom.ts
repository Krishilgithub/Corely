/**
 * Intercom actions. Intercom OAuth tokens belong to the workspace's app installation, so every write
 * names the teammate it is made as (`admin_id`): the ACTING person's own Intercom connection and its
 * admin id (Source.config.intercomAdminId), so a reply always comes from the person who approved it.
 * Needs the app permissions "Write conversations" and "Write users and companies" (notes), ticked on
 * the Noviant app in the Intercom Developer Hub. https://developers.intercom.com/docs/references/rest-api/
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import { intercomClientForSource, IntercomAuthError, type IntercomClient } from "@/modules/sources/connectors/intercom-client";
import { defineAction, PermanentActionError, type ActionAvailability, type ActionContext, type AnyActionDefinition } from "../types";

export const INTERCOM_WRITE_PERMISSIONS = ["Write conversations", "Write users and companies"];

async function findIntercomSource(workspaceId: string, userId: string) {
  return prisma.source.findFirst({
    where: { workspaceId, userId, type: "intercom", accessToken: { not: null } },
    select: { id: true, config: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function intercomAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const source = await findIntercomSource(workspaceId, actorId);
  return source ? { available: true } : { available: false, reason: "Connect Intercom first (your own account)", href: "/dashboard/sources" };
}

async function connectionFor(ctx: ActionContext): Promise<{ client: IntercomClient; adminId: string; appId: string | null }> {
  const source = await findIntercomSource(ctx.workspaceId, ctx.actor.id);
  if (!source) throw new PermanentActionError("Connect your Intercom account from Sources first: replies are sent as you.");
  const config = (source.config ?? {}) as { intercomAdminId?: unknown; intercomAppId?: unknown };
  const adminId = typeof config.intercomAdminId === "string" ? config.intercomAdminId : "";
  if (!adminId) throw new PermanentActionError("Reconnect Intercom from Sources: Noviant doesn't know which teammate you are yet.");
  try {
    const client = await intercomClientForSource(source.id, ctx.fetch ? { fetch: ctx.fetch } : {});
    return { client, adminId, appId: typeof config.intercomAppId === "string" ? config.intercomAppId : null };
  } catch (err) {
    if (err instanceof IntercomAuthError) throw new PermanentActionError(err.message);
    throw err;
  }
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof IntercomAuthError) throw new PermanentActionError(err.message);
    if (err instanceof HttpError) {
      if (err.status === 403) throw new PermanentActionError("The Noviant Intercom app isn't allowed to do this: ask an admin to grant write permissions, then reconnect Intercom.");
      if (err.status === 404) throw new PermanentActionError("Intercom couldn't find that conversation or contact.");
      if (err.status === 400 || err.status === 422) throw new PermanentActionError(err.message.replace(/^Intercom API HTTP \d+:?\s*/, "Intercom: ") || "Intercom rejected the request.");
    }
    throw err;
  }
}

const conversationId = z
  .string()
  .trim()
  .regex(/^\d{1,30}$/, "Use the conversation ID (the number in its URL).")
  .meta({ title: "Conversation", description: "Conversation ID, e.g. 215467895" });

/** Intercom bodies are HTML: send plain text as escaped paragraphs. */
export function toIntercomHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const replyToConversation = defineAction({
  type: "intercom.reply_to_conversation",
  provider: "intercom",
  label: "Reply to an Intercom conversation",
  description: "Reply to the customer, or add an internal note, on an Intercom conversation as the acting teammate.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    conversationId,
    body: z.string().trim().min(1, "Write the reply.").max(20_000).meta({ title: "Message", widget: "textarea" }),
    messageType: z
      .enum(["note", "comment"])
      .default("note")
      .meta({ title: "Send as", description: "note = internal, teammates only; comment = reply the customer sees", labels: { note: "Internal note", comment: "Reply to customer" } }),
  }),
  summarize: (i) =>
    `${i.messageType === "comment" ? "Reply to the customer in" : "Add an internal note to"} Intercom conversation ${i.conversationId}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: intercomAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const { client, adminId, appId } = await connectionFor(ctx);
      const data = await client.post<{ id?: string; conversation_parts?: { conversation_parts?: Array<{ id: string }> } }>(
        `/conversations/${encodeURIComponent(i.conversationId)}/reply`,
        { message_type: i.messageType, type: "admin", admin_id: adminId, body: toIntercomHtml(i.body) }
      );
      const parts = data.conversation_parts?.conversation_parts ?? [];
      return {
        conversationId: data.id ?? i.conversationId,
        partId: parts[parts.length - 1]?.id ?? null,
        messageType: i.messageType,
        url: appId ? `https://app.intercom.com/a/apps/${encodeURIComponent(appId)}/inbox/inbox/conversation/${encodeURIComponent(i.conversationId)}` : null,
      };
    }),
});

const createNote = defineAction({
  type: "intercom.create_note",
  provider: "intercom",
  label: "Add a note to an Intercom contact",
  description: "Add a note to a contact's profile in Intercom (visible to teammates), as the acting teammate.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    contact: z
      .string()
      .trim()
      .min(1, "Pick a contact.")
      .max(254)
      .refine((v) => /^[a-f0-9]{24}$/i.test(v) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Use the contact's Intercom ID or email address.")
      .meta({ title: "Contact", description: "Intercom contact ID or email address" }),
    body: z.string().trim().min(1, "Write the note.").max(20_000).meta({ title: "Note", widget: "textarea" }),
  }),
  summarize: (i) => `Add a note to Intercom contact ${i.contact}: “${i.body.slice(0, 140)}${i.body.length > 140 ? "…" : ""}”`,
  availability: intercomAvailability,
  run: async (ctx, i) =>
    guarded(async () => {
      const { client, adminId } = await connectionFor(ctx);
      let contactId = i.contact;
      if (i.contact.includes("@")) {
        const found = await client.post<{ data?: Array<{ id: string }> }>("/contacts/search", {
          query: { field: "email", operator: "=", value: i.contact.toLowerCase() },
          pagination: { per_page: 2 },
        });
        const hits = found.data ?? [];
        if (hits.length === 0) throw new PermanentActionError(`Intercom has no contact with the email ${i.contact}.`);
        if (hits.length > 1) throw new PermanentActionError(`Several Intercom contacts use ${i.contact}: use the contact ID instead.`);
        contactId = hits[0].id;
      }
      const note = await client.post<{ id?: string | number }>(`/contacts/${encodeURIComponent(contactId)}/notes`, { body: toIntercomHtml(i.body), admin_id: adminId });
      return { contactId, noteId: note.id !== undefined ? String(note.id) : null };
    }),
});

export const intercomActions: AnyActionDefinition[] = [replyToConversation, createNote];

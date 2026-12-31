/**
 * WhatsApp Business actions, sent with the ACTING person's own connected number.
 *
 * Only approved message templates: WhatsApp lets a business start or resume a conversation at any
 * time with an approved template, but free-form messages only within 24 hours of the customer's last
 * message (the "customer service window"). A workflow can't know whether that window is open, so
 * Noviant sends templates only; templates are created and approved in WhatsApp Manager. Templates
 * with a media header or dynamic button URLs need extra parameters and are refused with a clear
 * message. Needs whatsapp_business_messaging (send) and whatsapp_business_management (read templates).
 * The sent message is added to the contact's chat document. https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-message-templates
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { findTemplates, GraphError, sendWhatsappMessage, WhatsappAuthError, type WhatsappTemplate } from "@/modules/sources/connectors/whatsapp-api";
import { whatsappCredentials } from "@/modules/sources/connectors/whatsapp";
import { renderTemplateText, type WaInboxMessage } from "@/modules/sources/connectors/whatsapp-messages";
import { ingestWhatsappMessages, whatsappConfig } from "@/modules/sources/connectors/whatsapp-webhooks";
import { defineAction, PermanentActionError, type ActionAvailability, type AnyActionDefinition } from "../types";

export const WHATSAPP_WRITE_PERMISSIONS = ["whatsapp_business_messaging", "whatsapp_business_management"];

async function findWhatsappSources(workspaceId: string, userId: string) {
  return prisma.source.findMany({
    where: { workspaceId, userId, type: "whatsapp", accessToken: { not: null } },
    select: { id: true, workspaceId: true, accessToken: true, config: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function whatsappAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const sources = await findWhatsappSources(workspaceId, actorId);
  return sources.length ? { available: true } : { available: false, reason: "Connect a WhatsApp Business number first (your own)", href: "/dashboard/sources" };
}

/** "Ana, 12 May" or "name=Ana" per line (named templates). */
export function parseTemplateParams(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return value;
  return value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** What the body/header of a template needs, or why Noviant can't send it. */
export function templateRequirements(t: WhatsappTemplate): { bodyText: string; headerText: string | null; positional: number; named: string[]; unsupported: string | null } {
  const body = t.components?.find((c) => c.type?.toUpperCase() === "BODY");
  const header = t.components?.find((c) => c.type?.toUpperCase() === "HEADER");
  const buttons = t.components?.find((c) => c.type?.toUpperCase() === "BUTTONS");
  const bodyText = body?.text ?? "";
  const keys = [...new Set([...bodyText.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))];
  const named = t.parameter_format?.toUpperCase() === "NAMED" ? keys : [];
  const positional = named.length ? 0 : keys.filter((k) => /^\d+$/.test(k)).length;
  let unsupported: string | null = null;
  if (header && header.format && header.format.toUpperCase() !== "TEXT") unsupported = "templates with an image, video or document header";
  else if (header?.text && /\{\{/.test(header.text)) unsupported = "templates with a variable in the header";
  else if ((buttons?.buttons ?? []).some((b) => b.type?.toUpperCase() === "URL" && /\{\{/.test(b.url ?? "")) || (buttons?.buttons ?? []).some((b) => b.type?.toUpperCase() === "COPY_CODE" || b.type?.toUpperCase() === "OTP"))
    unsupported = "templates with dynamic buttons";
  return { bodyText, headerText: header?.text ?? null, positional, named, unsupported };
}

const sendTemplate = defineAction({
  type: "whatsapp.send_template_message",
  provider: "whatsapp",
  label: "Send a WhatsApp template message",
  description:
    "Send an approved WhatsApp message template from your connected business number. Only approved templates can be sent: free-form messages are only allowed within 24 hours of the customer's last message.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    to: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s().-]/g, ""))
      .pipe(z.string().regex(/^\+?[1-9]\d{6,14}$/, "Use the number in international format, e.g. +447700900123."))
      .meta({ title: "To", description: "Customer's number in international format, e.g. +447700900123" }),
    template: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{1,512}$/, "Use the template's name as shown in WhatsApp Manager (lowercase, underscores).")
      .meta({ title: "Template name" }),
    language: z
      .string()
      .trim()
      .regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/, "Use a language code such as en_US or pt_BR.")
      .default("en_US")
      .meta({ title: "Language", description: "Template language code, e.g. en_US" }),
    parameters: z
      .preprocess(parseTemplateParams, z.array(z.string().min(1).max(1024, "A parameter can be at most 1024 characters.")).max(20, "At most 20 parameters."))
      .default([])
      .meta({ title: "Parameters", description: "One per line, in order ({{1}}, {{2}}…), or name=value for named templates", widget: "textarea" }),
    fromPhoneNumberId: z
      .string()
      .trim()
      .regex(/^\d{5,30}$/, "Use the phone number ID of one of your connected numbers.")
      .optional()
      .meta({ title: "From number (phone number ID)", description: "Leave empty to use your first connected number" }),
  }),
  summarize: (i) => `Send the WhatsApp template “${i.template}” (${i.language}) to ${i.to.startsWith("+") ? i.to : `+${i.to}`}${i.parameters.length ? ` with ${i.parameters.length} parameter${i.parameters.length === 1 ? "" : "s"}` : ""}`,
  availability: whatsappAvailability,
  run: async (ctx, i) => {
    const sources = await findWhatsappSources(ctx.workspaceId, ctx.actor.id);
    const source = i.fromPhoneNumberId ? sources.find((s) => whatsappConfig(s.config).phoneNumberId === i.fromPhoneNumberId) : sources[0];
    if (!source) throw new PermanentActionError(i.fromPhoneNumberId ? "That number isn't one of your connected WhatsApp numbers." : "Connect your WhatsApp Business number from Sources first.");
    const cfg = whatsappConfig(source.config);
    if (!cfg.phoneNumberId || !cfg.wabaId) throw new PermanentActionError("Reconnect WhatsApp Business from Sources: this connection is missing its account details.");
    const deps = ctx.fetch ? { fetch: ctx.fetch } : {};
    const to = i.to.replace(/^\+/, "");

    try {
      const creds = whatsappCredentials(source);
      const matches = await findTemplates(creds, cfg.wabaId, i.template, deps);
      const template = matches.find((t) => t.language === i.language) ?? null;
      if (!template) {
        const langs = matches.map((t) => t.language).filter(Boolean);
        throw new PermanentActionError(
          langs.length ? `The template “${i.template}” has no ${i.language} version (it has: ${langs.join(", ")}).` : `There is no template called “${i.template}” in this WhatsApp Business Account.`
        );
      }
      if (template.status?.toUpperCase() !== "APPROVED") {
        throw new PermanentActionError(`The template “${i.template}” is ${template.status?.toLowerCase() ?? "not approved"}: only approved templates can be sent.`);
      }
      const req = templateRequirements(template);
      if (req.unsupported) throw new PermanentActionError(`Noviant can't send ${req.unsupported} yet. Use a template with a text-only header and body variables.`);

      let parameters: Array<{ type: "text"; text: string; parameter_name?: string }>;
      let rendered: Array<{ name?: string; value: string }>;
      if (req.named.length) {
        const pairs = i.parameters.map((p) => {
          const at = p.indexOf("=");
          return at > 0 ? { name: p.slice(0, at).trim(), value: p.slice(at + 1).trim() } : { name: "", value: p };
        });
        const missing = req.named.filter((n) => !pairs.some((p) => p.name === n && p.value));
        if (missing.length) throw new PermanentActionError(`The template needs these parameters as name=value lines: ${missing.join(", ")}.`);
        rendered = req.named.map((n) => pairs.find((p) => p.name === n)!);
        parameters = rendered.map((p) => ({ type: "text", text: p.value, parameter_name: p.name }));
      } else {
        if (i.parameters.length !== req.positional) {
          throw new PermanentActionError(`The template “${i.template}” needs ${req.positional} parameter${req.positional === 1 ? "" : "s"}; ${i.parameters.length} given.`);
        }
        rendered = i.parameters.map((value) => ({ value }));
        parameters = i.parameters.map((text) => ({ type: "text", text }));
      }

      const sent = await sendWhatsappMessage(
        creds,
        cfg.phoneNumberId,
        {
          to,
          type: "template",
          template: { name: template.name, language: { code: i.language }, ...(parameters.length ? { components: [{ type: "body", parameters }] } : {}) },
        },
        deps
      );
      const messageId = sent.messages?.[0]?.id;
      if (!messageId) throw new PermanentActionError("WhatsApp didn't accept the message.");

      // Keep the outgoing message in the contact's chat (there is no API to read it back later).
      const text = [req.headerText, renderTemplateText(req.bodyText, rendered)].filter(Boolean).join("\n");
      const message: WaInboxMessage = {
        id: messageId,
        phoneNumberId: cfg.phoneNumberId,
        direction: "out",
        contactWaId: sent.contacts?.[0]?.wa_id?.replace(/\D/g, "") || to,
        timestamp: Math.floor(Date.now() / 1000),
        type: "template",
        text: text || `[Template ${template.name}]`,
        authorName: `${ctx.actor.name || ctx.actor.email} via Noviant`,
      };
      await ingestWhatsappMessages(source, [message]).catch((err) =>
        console.error("[WhatsApp action] Could not record the sent message:", err instanceof Error ? err.message : err)
      );
      return { messageId, to: `+${to}`, template: template.name, language: i.language, status: sent.messages?.[0]?.message_status ?? "accepted" };
    } catch (err) {
      if (err instanceof PermanentActionError) throw err;
      if (err instanceof WhatsappAuthError) throw new PermanentActionError(err.message);
      if (err instanceof GraphError) {
        if (err.code === 131030) throw new PermanentActionError("This number isn't on the test recipient list of your WhatsApp app. Add it in Meta for Developers, or use a live number.");
        if (err.code === 131026) throw new PermanentActionError("WhatsApp couldn't deliver to that number (it may not use WhatsApp).");
        if (err.code === 132001) throw new PermanentActionError(`WhatsApp has no approved “${i.template}” template in ${i.language}.`);
        if (err.code === 10 || err.code === 200 || err.status === 403) throw new PermanentActionError("The connected token can't send messages: it needs the whatsapp_business_messaging permission. Reconnect WhatsApp Business.");
        throw new PermanentActionError(err.message);
      }
      throw err;
    }
  },
});

export const whatsappActions: AnyActionDefinition[] = [sendTemplate];

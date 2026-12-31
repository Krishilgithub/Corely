/** Send an email through lib/email.ts (Resend or SMTP; EMAIL_PROVIDER / RESEND_API_KEY / SMTP_*). */
import { z } from "zod";
import { escapeHtml, renderLayout, resolveProvider, sendEmail } from "@/lib/email";
import { defineAction, PermanentActionError, type ActionAvailability, type AnyActionDefinition } from "../types";

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const MAX_RECIPIENTS = 10;

/** "a@x.com, b@y.com" or ["a@x.com"] → a clean, de-duplicated list. */
export function parseRecipients(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/[,;\s]+/) : [];
  return [...new Set(raw.map((r) => r.trim().toLowerCase()).filter(Boolean))];
}

export async function emailAvailability(): Promise<ActionAvailability> {
  try {
    return resolveProvider() ? { available: true } : { available: false, reason: "Email isn't configured on this server (EMAIL_PROVIDER)" };
  } catch {
    return { available: false, reason: "Email is misconfigured on this server (EMAIL_PROVIDER)" };
  }
}

const send = defineAction({
  type: "email.send",
  provider: "email",
  label: "Send an email",
  description: `Send a plain-text email from Noviant to up to ${MAX_RECIPIENTS} addresses.`,
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    to: z
      .preprocess(
        parseRecipients,
        z
          .array(z.string().regex(EMAIL_RE, "One of the addresses isn't valid."))
          .min(1, "Add at least one recipient.")
          .max(MAX_RECIPIENTS, `At most ${MAX_RECIPIENTS} recipients.`)
      )
      .meta({ title: "To", description: "Addresses separated by commas" }),
    subject: z
      .string()
      .trim()
      .min(1, "Write a subject.")
      .max(200)
      .refine((s) => !/[\r\n]/.test(s), "The subject must be one line.")
      .meta({ title: "Subject" }),
    body: z.string().trim().min(1, "Write the message.").max(20_000).meta({ title: "Message", widget: "textarea" }),
  }),
  summarize: (i) => `Email ${i.to.join(", ")}: “${i.subject.slice(0, 120)}”`,
  availability: emailAvailability,
  run: async (_ctx, i) => {
    const paragraphs = i.body
      .split(/\n{2,}/)
      .map((p) => `<p style="margin:0 0 12px;line-height:1.5;">${escapeHtml(p).replace(/\n/g, "<br />")}</p>`)
      .join("");
    const result = await sendEmail({ to: i.to, subject: i.subject, html: renderLayout(i.subject, paragraphs), text: i.body });
    if (!result.success) {
      const msg = result.error.message;
      if (/not configured|Invalid recipient|single line|EMAIL_PROVIDER/i.test(msg)) throw new PermanentActionError(msg);
      throw new Error(`Email send failed: ${msg}`);
    }
    return { provider: result.provider, delivered: result.delivered, id: result.id ?? null, recipients: i.to.length };
  },
});

export const emailActions: AnyActionDefinition[] = [send];

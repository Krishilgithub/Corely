/** WhatsApp, Zendesk and Intercom actions: input validation, and the exact API payloads against mocked HTTP. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { getAction, validateActionInput } from "../registry";
import { templateRequirements } from "./whatsapp";
import { toIntercomHtml } from "./intercom";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("support & messaging action inputs", () => {
  it("are registered, external and approval-gated", () => {
    for (const type of ["whatsapp.send_template_message", "zendesk.add_comment", "zendesk.create_ticket", "zendesk.update_status", "intercom.reply_to_conversation", "intercom.create_note"]) {
      const a = getAction(type);
      expect(a, type).toBeTruthy();
      expect(a!.external).toBe(true);
      expect(a!.requiresApproval).toBe(true);
    }
  });

  it("validates WhatsApp template messages", () => {
    expect(validateActionInput("whatsapp.send_template_message", { to: "+44 7700 900-123", template: "order_update", parameters: "Ana\n#42\n" })).toMatchObject({
      ok: true,
      value: { to: "+447700900123", language: "en_US", parameters: ["Ana", "#42"] },
    });
    expect(validateActionInput("whatsapp.send_template_message", { to: "12", template: "x" }).ok).toBe(false);
    expect(validateActionInput("whatsapp.send_template_message", { to: "+447700900123", template: "Order Update!" }).ok).toBe(false);
    expect(validateActionInput("whatsapp.send_template_message", { to: "+447700900123", template: "ok", language: "english" }).ok).toBe(false);
    expect(validateActionInput("whatsapp.send_template_message", { to: "+447700900123", template: "ok", parameters: Array.from({ length: 21 }, () => "x") }).ok).toBe(false);
    expect(getAction("whatsapp.send_template_message")!.summarize({ to: "447700900123", template: "order_update", language: "en_US", parameters: ["a"] })).toBe(
      "Send the WhatsApp template “order_update” (en_US) to +447700900123 with 1 parameter"
    );
  });

  it("validates Zendesk and Intercom inputs", () => {
    expect(validateActionInput("zendesk.add_comment", { ticketId: "1234", body: "Looking" })).toMatchObject({ ok: true, value: { ticketId: 1234, visibility: "internal" } });
    expect(validateActionInput("zendesk.add_comment", { ticketId: "12a", body: "x" }).ok).toBe(false);
    expect(validateActionInput("zendesk.add_comment", { ticketId: 1, body: "x", visibility: "everyone" }).ok).toBe(false);
    expect(validateActionInput("zendesk.update_status", { ticketId: 1, status: "closed" }).ok).toBe(false);
    expect(validateActionInput("zendesk.update_status", { ticketId: 1, status: "solved" }).ok).toBe(true);
    expect(validateActionInput("zendesk.create_ticket", { subject: "two\nlines", body: "x" }).ok).toBe(false);
    expect(validateActionInput("zendesk.create_ticket", { subject: "Help", body: "x", requesterEmail: "not-email" }).ok).toBe(false);
    expect(validateActionInput("zendesk.create_ticket", { subject: "Help", body: "x", tags: "vip, <script>" }).ok).toBe(false);
    expect(validateActionInput("intercom.reply_to_conversation", { conversationId: "215467895", body: "hi" })).toMatchObject({ ok: true, value: { messageType: "note" } });
    expect(validateActionInput("intercom.reply_to_conversation", { conversationId: "../admins", body: "hi" }).ok).toBe(false);
    expect(validateActionInput("intercom.create_note", { contact: "5f1a2b3c4d5e6f7a8b9c0d1e", body: "VIP" }).ok).toBe(true);
    expect(validateActionInput("intercom.create_note", { contact: "ana@client.test", body: "VIP" }).ok).toBe(true);
    expect(validateActionInput("intercom.create_note", { contact: "nobody", body: "VIP" }).ok).toBe(false);
  });

  it("knows which templates it can fill", () => {
    expect(templateRequirements({ name: "t", components: [{ type: "BODY", text: "Hi {{1}}, order {{2}}" }] })).toMatchObject({ positional: 2, named: [], unsupported: null });
    expect(templateRequirements({ name: "t", parameter_format: "NAMED", components: [{ type: "BODY", text: "Hi {{first_name}}" }] })).toMatchObject({ named: ["first_name"] });
    expect(templateRequirements({ name: "t", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "x" }] }).unsupported).toMatch(/image/);
    expect(toIntercomHtml("a <b>\n\nsecond\nline")).toBe("<p>a &lt;b&gt;</p><p>second<br>line</p>");
  });
});

describeDb("WhatsApp, Zendesk and Intercom actions (mocked HTTP)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const { PermanentActionError } = await import("../types");
  const tag = randomUUID().slice(0, 8);
  const PHONE = `7${Date.now()}`.slice(0, 15);
  let ws = "";
  let actor: import("../types").ActionActor;
  let other: import("../types").ActionActor;
  let waSourceId = "";

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `Sup ${tag}`, slug: `sup-${tag}` } })).id;
    const u = await prisma.user.create({ data: { workspaceId: ws, email: `sup-${tag}@example.test`, name: "Sam", role: "member" } });
    const o = await prisma.user.create({ data: { workspaceId: ws, email: `sup-o-${tag}@example.test`, role: "member" } });
    actor = { id: u.id, workspaceId: ws, email: u.email, name: "Sam", roleId: null, workspaceRole: null };
    other = { ...actor, id: o.id, email: o.email, name: null };
    await prisma.source.create({ data: { workspaceId: ws, userId: u.id, type: "zendesk", name: "acme.zendesk.com", accessToken: encrypt("zd-tok"), config: { zendeskSubdomain: "acme" } } });
    await prisma.source.create({ data: { workspaceId: ws, userId: u.id, type: "intercom", name: "Acme", accessToken: encrypt("ic-tok"), config: { intercomAdminId: "991", intercomAppId: "abc123", intercomApiBase: "https://api.eu.intercom.io" } } });
    waSourceId = (
      await prisma.source.create({
        data: { workspaceId: ws, userId: u.id, type: "whatsapp", name: "Acme (WhatsApp)", accessToken: encrypt("wa-tok"), config: { phoneNumberId: PHONE, wabaId: "4242", connection: "manual", appSecret: encrypt("wa-secret") } },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: ws } });
    await prisma.source.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  const calls = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? "GET", headers: new Headers((init as RequestInit | undefined)?.headers), body: (init as RequestInit | undefined)?.body ? JSON.parse(String((init as RequestInit).body)) : undefined }));

  it("zendesk actions send the right payloads with the actor's token", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ ticket: { id: 77, status: "open" }, audit: { id: 5 } }))
      .mockResolvedValueOnce(json({ ticket: { id: 78, status: "new" } }))
      .mockResolvedValueOnce(json({ ticket: { id: 77, status: "solved" } }));
    expect(await getAction("zendesk.add_comment")!.run({ workspaceId: ws, actor, fetch }, { ticketId: 77, body: "Checked logs", visibility: "internal" })).toMatchObject({ ticketId: 77, url: "https://acme.zendesk.com/agent/tickets/77" });
    await getAction("zendesk.create_ticket")!.run({ workspaceId: ws, actor, fetch }, { subject: "VPN down", body: "Since 9am", requesterEmail: "cara@client.test", priority: "high", tags: "vpn, urgent issue" });
    await getAction("zendesk.update_status")!.run({ workspaceId: ws, actor, fetch }, { ticketId: 77, status: "solved" });
    const c = calls(fetch);
    expect(c[0]).toMatchObject({ url: "https://acme.zendesk.com/api/v2/tickets/77.json", method: "PUT", body: { ticket: { comment: { body: "Checked logs", public: false } } } });
    expect(c[0].headers.get("authorization")).toBe("Bearer zd-tok");
    expect(c[1]).toMatchObject({
      url: "https://acme.zendesk.com/api/v2/tickets.json",
      method: "POST",
      body: { ticket: { subject: "VPN down", comment: { body: "Since 9am" }, requester: { email: "cara@client.test", name: "cara" }, priority: "high", tags: ["vpn", "urgent_issue"] } },
    });
    expect(c[2]).toMatchObject({ method: "PUT", body: { ticket: { status: "solved" } } });

    const forbidden = vi.fn().mockResolvedValueOnce(json({ error: "Forbidden" }, 403));
    await expect(getAction("zendesk.update_status")!.run({ workspaceId: ws, actor, fetch: forbidden }, { ticketId: 1, status: "open" })).rejects.toBeInstanceOf(PermanentActionError);
    await expect(getAction("zendesk.add_comment")!.run({ workspaceId: ws, actor: other, fetch }, { ticketId: 1, body: "x", visibility: "public" })).rejects.toThrow(/Connect your Zendesk/);
  });

  it("intercom actions reply as the actor's admin and find contacts by email", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ id: "555", conversation_parts: { conversation_parts: [{ id: "p9" }] } }))
      .mockResolvedValueOnce(json({ data: [{ id: "c1" }] }))
      .mockResolvedValueOnce(json({ id: 31 }));
    expect(await getAction("intercom.reply_to_conversation")!.run({ workspaceId: ws, actor, fetch }, { conversationId: "555", body: "We're on it", messageType: "comment" })).toMatchObject({
      conversationId: "555",
      partId: "p9",
      url: "https://app.intercom.com/a/apps/abc123/inbox/inbox/conversation/555",
    });
    expect(await getAction("intercom.create_note")!.run({ workspaceId: ws, actor, fetch }, { contact: "Ana@Client.test", body: "Renewal due" })).toEqual({ contactId: "c1", noteId: "31" });
    const c = calls(fetch);
    expect(c[0]).toMatchObject({ url: "https://api.eu.intercom.io/conversations/555/reply", method: "POST", body: { message_type: "comment", type: "admin", admin_id: "991", body: "<p>We're on it</p>" } });
    expect(c[0].headers.get("intercom-version")).toBe("2.11");
    expect(c[1].body).toMatchObject({ query: { field: "email", operator: "=", value: "ana@client.test" } });
    expect(c[2]).toMatchObject({ url: "https://api.eu.intercom.io/contacts/c1/notes", body: { body: "<p>Renewal due</p>", admin_id: "991" } });
  });

  it("whatsapp.send_template_message sends only approved templates with the right parameters and records the message", async () => {
    const approved = { name: "order_update", status: "APPROVED", language: "en_US", components: [{ type: "BODY", text: "Hi {{1}}, order {{2}} has shipped." }] };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/message_templates")) return json({ data: [approved, { ...approved, language: "es", status: "PENDING" }] });
      if (url.includes(`/${PHONE}/messages`)) return json({ messaging_product: "whatsapp", contacts: [{ input: "+447700900123", wa_id: "447700900123" }], messages: [{ id: "wamid.SENT1", message_status: "accepted" }] });
      return json({ error: { message: "unexpected" } }, 500);
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const out = await getAction("whatsapp.send_template_message")!.run({ workspaceId: ws, actor, fetch }, { to: "+447700900123", template: "order_update", language: "en_US", parameters: ["Ana", "#42"] });
    expect(out).toMatchObject({ messageId: "wamid.SENT1", to: "+447700900123", status: "accepted" });
    const c = calls(fetchMock);
    expect(c[0].url).toContain("/4242/message_templates?name=order_update");
    expect(c[0].url).toContain("appsecret_proof=");
    expect(c[1]).toMatchObject({
      method: "POST",
      body: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "447700900123",
        type: "template",
        template: { name: "order_update", language: { code: "en_US" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "#42" }] }] },
      },
    });
    expect(c[1].headers.get("authorization")).toBe("Bearer wa-tok");
    const src = await prisma.source.findUnique({ where: { id: waSourceId }, select: { syncCursor: true } });
    expect((src!.syncCursor as { inbox: unknown[] }).inbox).toEqual([
      expect.objectContaining({ id: "wamid.SENT1", direction: "out", contactWaId: "447700900123", type: "template", text: "Hi Ana, order #42 has shipped.", authorName: "Sam via Noviant" }),
    ]);

    const run = (input: Record<string, unknown>) => getAction("whatsapp.send_template_message")!.run({ workspaceId: ws, actor, fetch }, { to: "+447700900123", language: "en_US", parameters: [], ...input });
    await expect(run({ template: "order_update", language: "es" })).rejects.toThrow(/only approved templates/);
    await expect(run({ template: "order_update", parameters: ["only one"] })).rejects.toThrow(/needs 2 parameters; 1 given/);
    await expect(run({ template: "order_update", language: "fr" })).rejects.toThrow(/no fr version/);
    await expect(run({ template: "order_update", fromPhoneNumberId: "12345" })).rejects.toThrow(/isn't one of your connected/);
    await expect(getAction("whatsapp.send_template_message")!.run({ workspaceId: ws, actor: other, fetch }, { to: "+447700900123", template: "x", language: "en_US", parameters: [] })).rejects.toBeInstanceOf(PermanentActionError);
    // Only the one successful send went out.
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/messages"))).toHaveLength(1);
  });
});

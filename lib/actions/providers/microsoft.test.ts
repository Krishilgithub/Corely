/** Microsoft 365 actions: input validation, Graph payloads and error mapping (mocked fetch and DB). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sources: Array<Record<string, unknown>> = [];
vi.mock("@/lib/db", () => ({
  prisma: {
    source: {
      findMany: vi.fn(async ({ where }: { where: { type: string; userId: string } }) => sources.filter((s) => s.type === where.type && s.userId === where.userId)),
      update: vi.fn(async () => ({})),
    },
  },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));

import { createFetchRouter, json } from "@/modules/sources/connectors/microsoft-test-harness";
import { getAction, validateActionInput } from "../registry";
import { PermanentActionError, type ActionActor } from "../types";
import { channelMessagePayload, createEventPayload, sendMailPayload, textToHtml } from "./microsoft";

const actor: ActionActor = { id: "user-1", workspaceId: "ws-1", email: "owner@contoso.test", name: null, roleId: null, workspaceRole: null };
const source = (type: string, scopes: string[]) => ({
  id: `src-${type}`,
  workspaceId: "ws-1",
  userId: "user-1",
  type,
  accessToken: "graph-token",
  refreshToken: "rt",
  tokenExpiry: new Date(Date.now() + 3600_000),
  config: { tenantId: "t", scopes },
});

beforeEach(() => {
  sources.length = 0;
  process.env.MICROSOFT_CLIENT_ID = "cid";
  process.env.MICROSOFT_CLIENT_SECRET = "secret";
});

describe("Microsoft 365 action inputs and payloads", () => {
  it("validates inputs", () => {
    expect(validateActionInput("outlook.send_mail", { to: "a@x.com, b@y.org", subject: "S", body: "B" })).toMatchObject({ ok: true, value: { to: ["a@x.com", "b@y.org"] } });
    expect(validateActionInput("outlook.send_mail", { to: "nope", subject: "S", body: "B" }).ok).toBe(false);
    expect(validateActionInput("outlook.send_mail", { to: "a@x.com", subject: "two\nlines", body: "B" }).ok).toBe(false);
    expect(validateActionInput("teams.post_channel_message", { teamId: "00000000-0000-0000-0000-000000000001", channelId: "19:abc@thread.tacv2", text: "hi" }).ok).toBe(true);
    expect(validateActionInput("teams.post_channel_message", { teamId: "../../me", channelId: "19:abc@thread.tacv2", text: "hi" }).ok).toBe(false);
    expect(validateActionInput("teams.post_channel_message", { teamId: "00000000-0000-0000-0000-000000000001", channelId: "general", text: "hi" }).ok).toBe(false);
    expect(validateActionInput("outlook.create_event", { subject: "Sync", start: "2026-12-01T10:00", end: "2026-12-01T10:30" })).toMatchObject({ ok: true, value: { timeZone: "UTC" } });
    expect(validateActionInput("outlook.create_event", { subject: "Sync", start: "2026-12-01T10:00", end: "2026-12-01T09:00" }).ok).toBe(false);
    for (const type of ["outlook.send_mail", "teams.post_channel_message", "outlook.create_event"]) expect(getAction(type)!.requiresApproval).toBe(true);
  });

  it("builds Graph payloads; Teams text is escaped, never interpreted as HTML", () => {
    expect(sendMailPayload({ to: ["a@x.com"], cc: ["c@x.com"], subject: "Hi", body: "Body" })).toEqual({
      message: { subject: "Hi", body: { contentType: "Text", content: "Body" }, toRecipients: [{ emailAddress: { address: "a@x.com" } }], ccRecipients: [{ emailAddress: { address: "c@x.com" } }] },
      saveToSentItems: true,
    });
    expect(channelMessagePayload("<img src=x onerror=alert(1)>\nline2\n\npara")).toEqual({
      body: { contentType: "html", content: "<p>&lt;img src=x onerror=alert(1)&gt;<br>line2</p><p>para</p>" },
    });
    expect(textToHtml("a & b")).toBe("<p>a &amp; b</p>");
    expect(createEventPayload({ subject: "S", start: "2026-12-01T10:00", end: "2026-12-01T11:00", timeZone: "Europe/London", attendees: ["a@x.com"], online: true })).toEqual({
      subject: "S",
      start: { dateTime: "2026-12-01T10:00", timeZone: "Europe/London" },
      end: { dateTime: "2026-12-01T11:00", timeZone: "Europe/London" },
      attendees: [{ emailAddress: { address: "a@x.com" }, type: "required" }],
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
    });
  });
});

describe("Microsoft 365 actions against a mocked Graph", () => {
  it("outlook.send_mail posts /me/sendMail with the actor's own token", async () => {
    sources.push(source("microsoft_outlook", ["mail.read", "mail.send"]));
    const r = createFetchRouter().on("POST", "/me/sendMail", () => new Response(null, { status: 202 }));
    const out = await getAction("outlook.send_mail")!.run({ workspaceId: "ws-1", actor, fetch: r.fetch }, { to: ["a@x.com"], subject: "Hi", body: "Hello" });
    expect(out).toEqual({ sent: true, recipients: 1 });
    expect(r.calls[0].headers.authorization).toBe("Bearer graph-token");
    expect(r.calls[0].body).toMatchObject({ message: { subject: "Hi" }, saveToSentItems: true });
  });

  it("teams.post_channel_message posts a reply in a thread", async () => {
    sources.push(source("microsoft_teams", ["channelmessage.send"]));
    const r = createFetchRouter().on("POST", /\/teams\/[\w-]+\/channels\/19%3Aabc%40thread\.tacv2\/messages\/123456\/replies$/, { id: "999", webUrl: "https://teams.microsoft.com/l/message/999" });
    const out = await getAction("teams.post_channel_message")!.run(
      { workspaceId: "ws-1", actor, fetch: r.fetch },
      { teamId: "00000000-0000-0000-0000-000000000001", channelId: "19:abc@thread.tacv2", text: "Done", replyToMessageId: "123456" }
    );
    expect(out).toEqual({ messageId: "999", url: "https://teams.microsoft.com/l/message/999" });
  });

  it("outlook.create_event posts /me/events and returns the Teams link", async () => {
    sources.push(source("microsoft_calendar", ["calendars.readwrite"]));
    const r = createFetchRouter().on("POST", "/me/events", { id: "ev1", webLink: "https://outlook/ev1", onlineMeeting: { joinUrl: "https://teams/join" } });
    const out = await getAction("outlook.create_event")!.run({ workspaceId: "ws-1", actor, fetch: r.fetch }, { subject: "S", start: "2026-12-01T10:00", end: "2026-12-01T11:00", timeZone: "UTC", online: true });
    expect(out).toEqual({ eventId: "ev1", url: "https://outlook/ev1", joinUrl: "https://teams/join" });
  });

  it("needs the write scope and maps Graph refusals to permanent errors; 5xx is not retried", async () => {
    const send = getAction("outlook.send_mail")!;
    const input = { to: ["a@x.com"], subject: "Hi", body: "Hello" };
    await expect(send.run({ workspaceId: "ws-1", actor, fetch: createFetchRouter().fetch }, input)).rejects.toThrow(/Connect your Outlook account/);
    sources.push(source("microsoft_outlook", ["mail.read"]));
    await expect(send.run({ workspaceId: "ws-1", actor, fetch: createFetchRouter().fetch }, input)).rejects.toThrow(/reconnect Outlook from Sources to grant Mail.Send/);
    expect(await send.availability!("ws-1", "user-1")).toMatchObject({ available: false, reason: expect.stringContaining("Reconnect Outlook") });

    sources.length = 0;
    sources.push(source("microsoft_outlook", ["mail.send"]));
    const forbidden = createFetchRouter().on("POST", "/me/sendMail", () => json({ error: { code: "ErrorAccessDenied" } }, 403));
    await expect(send.run({ workspaceId: "ws-1", actor, fetch: forbidden.fetch }, input)).rejects.toBeInstanceOf(PermanentActionError);

    const flaky = createFetchRouter().on("POST", "/me/sendMail", () => json({ error: { code: "ServiceError" } }, 504));
    await expect(send.run({ workspaceId: "ws-1", actor, fetch: flaky.fetch }, input)).rejects.not.toBeInstanceOf(PermanentActionError);
    expect(flaky.calls).toHaveLength(1);
  });
});

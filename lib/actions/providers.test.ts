/** Action input validation, plus the Linear and Slack actions against mocked HTTP (DB for the connections). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";
import { getAction, listActions, validateActionInput, actionJsonSchema } from "./registry";
import { defuseBroadcasts } from "./providers/slack";
import { parseRecipients } from "./providers/email";

process.env.ENCRYPTION_KEY ||= "actions-test-key";

describe("action registry and input validation", () => {
  it("every action has a unique type, a provider and a JSON schema", () => {
    const types = listActions().map((a) => a.type);
    expect(new Set(types).size).toBe(types.length);
    for (const a of listActions()) {
      expect(a.type.startsWith(`${a.provider}.`) || a.type === "condition").toBe(true);
      expect(actionJsonSchema(a)).toMatchObject({ type: "object" });
      if (a.external) expect(a.requiresApproval).toBe(true);
    }
  });
  it("validates Slack, Linear, email and HTTP inputs", () => {
    expect(validateActionInput("slack.post_message", { channel: "#eng", text: "hi" }).ok).toBe(true);
    expect(validateActionInput("slack.post_message", { channel: "#eng", text: "" })).toMatchObject({ ok: false });
    expect(validateActionInput("slack.post_message", { channel: "eng; rm", text: "x" }).ok).toBe(false);
    expect(validateActionInput("linear.create_issue", { team: "ENG", title: "Bug", priority: "2" })).toMatchObject({ ok: true, value: { priority: 2 } });
    expect(validateActionInput("linear.create_issue", { team: "ENG", title: "Bug", priority: 9 }).ok).toBe(false);
    expect(validateActionInput("linear.add_comment", { issue: "ENG-12", body: "x" }).ok).toBe(true);
    expect(validateActionInput("linear.add_comment", { issue: "../../x", body: "x" }).ok).toBe(false);
    expect(validateActionInput("email.send", { to: "a@x.com, b@y.org", subject: "S", body: "B" })).toMatchObject({ ok: true, value: { to: ["a@x.com", "b@y.org"] } });
    expect(validateActionInput("email.send", { to: "not-an-email", subject: "S", body: "B" }).ok).toBe(false);
    expect(validateActionInput("email.send", { to: "a@x.com", subject: "line\nbreak", body: "B" }).ok).toBe(false);
    expect(validateActionInput("email.send", { to: Array.from({ length: 11 }, (_, i) => `u${i}@x.com`), subject: "S", body: "B" }).ok).toBe(false);
    expect(validateActionInput("http.request", { url: "https://hooks.example.com/x", body: "{}" })).toMatchObject({ ok: true, value: { method: "POST" } });
    expect(validateActionInput("http.request", { url: "nope" }).ok).toBe(false);
    expect(validateActionInput("corely.notify", { title: "t", message: "m", link: "https://evil.example" }).ok).toBe(false);
    expect(validateActionInput("nope.nothing", {})).toMatchObject({ ok: false, error: expect.stringContaining("Unknown action") });
  });
  it("defuses Slack broadcast mentions and parses recipients", () => {
    expect(defuseBroadcasts("hey <!channel> and <!here|here> <!everyone>")).toBe("hey @channel and @here @everyone");
    expect(parseRecipients("A@x.com; b@y.com a@x.com")).toEqual(["a@x.com", "b@y.com"]);
  });
  it("summaries say what will happen in plain words", () => {
    expect(getAction("linear.create_issue")!.summarize({ team: "eng", title: "Fix login", priority: 2 })).toBe("Create a Linear issue in ENG: “Fix login” (High priority)");
    expect(getAction("email.send")!.summarize({ to: ["a@x.com"], subject: "Hi", body: "x" })).toBe("Email a@x.com: “Hi”");
  });
});

describeDb("Slack and Linear actions (mocked HTTP)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const { PermanentActionError } = await import("./types");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let actor: import("./types").ActionActor;
  let other: import("./types").ActionActor;

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `Act ${tag}`, slug: `act-${tag}` } })).id;
    const u = await prisma.user.create({ data: { workspaceId: ws, email: `act-${tag}@example.test`, role: "member" } });
    const o = await prisma.user.create({ data: { workspaceId: ws, email: `act-o-${tag}@example.test`, role: "member" } });
    actor = { id: u.id, workspaceId: ws, email: u.email, name: null, roleId: null, workspaceRole: null };
    other = { ...actor, id: o.id, email: o.email };
    await prisma.source.create({ data: { workspaceId: ws, userId: u.id, type: "linear", name: "Linear", accessToken: encrypt("lin_test_token"), config: {} } });
  });
  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("linear.create_issue resolves the team key and creates the issue with the actor's token", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ data: { teams: { nodes: [{ id: "team-uuid", key: "ENG", name: "Engineering" } ] } } }))
      .mockResolvedValueOnce(json({ data: { issueCreate: { success: true, issue: { id: "i1", identifier: "ENG-42", url: "https://linear.app/acme/issue/ENG-42", title: "Fix login" } } } }));
    const out = await getAction("linear.create_issue")!.run({ workspaceId: ws, actor, fetch }, { team: "eng", title: "Fix login", description: "Steps", priority: 2 });
    expect(out).toMatchObject({ identifier: "ENG-42", url: "https://linear.app/acme/issue/ENG-42" });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [, init] = fetch.mock.calls[1];
    expect(init.headers.Authorization).toBe("Bearer lin_test_token");
    expect(JSON.parse(init.body).variables.input).toEqual({ teamId: "team-uuid", title: "Fix login", description: "Steps", priority: 2 });
  });

  it("linear.add_comment looks the issue up then comments", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ data: { issue: { id: "i9", identifier: "ENG-9", url: "u" } } }))
      .mockResolvedValueOnce(json({ data: { commentCreate: { success: true, comment: { id: "c1", url: "https://linear.app/c1" } } } }));
    const out = await getAction("linear.add_comment")!.run({ workspaceId: ws, actor, fetch }, { issue: "ENG-9", body: "Looks good" });
    expect(out).toMatchObject({ commentId: "c1", issue: "ENG-9" });
    expect(JSON.parse(fetch.mock.calls[1][1].body).variables.input).toEqual({ issueId: "i9", body: "Looks good" });
  });

  it("a read-only Linear token gives a reconnect message, and people without Linear are told to connect", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ errors: [{ message: "Invalid scope: write required", extensions: { code: "FORBIDDEN" } }] }, 200));
    await expect(getAction("linear.add_comment")!.run({ workspaceId: ws, actor, fetch }, { issue: "ENG-9", body: "x" })).rejects.toThrow(/reconnect Linear/i);
    await expect(getAction("linear.create_issue")!.run({ workspaceId: ws, actor: other, fetch }, { team: "ENG", title: "x" })).rejects.toBeInstanceOf(PermanentActionError);
    expect(await getAction("linear.create_issue")!.availability!(ws, other.id)).toMatchObject({ available: false, reason: expect.stringMatching(/Connect Linear/) });
    expect(await getAction("linear.create_issue")!.availability!(ws, actor.id)).toMatchObject({ available: true });
  });

  it("Slack availability says connect first, then reconnect when chat:write is missing", async () => {
    const slack = getAction("slack.post_message")!;
    expect(await slack.availability!(ws, actor.id)).toMatchObject({ available: false, reason: "Connect Slack first" });
    const src = await prisma.source.create({ data: { workspaceId: ws, userId: actor.id, type: "slack", name: "S", accessToken: encrypt("xoxb"), config: { scope: "channels:read" } } });
    expect(await slack.availability!(ws, actor.id)).toMatchObject({ available: false, reason: expect.stringMatching(/Reconnect Slack/) });
    await expect(slack.run({ workspaceId: ws, actor, fetch: vi.fn() }, { channel: "C1", text: "x" })).rejects.toThrow(/chat:write/);
    await prisma.source.update({ where: { id: src.id }, data: { config: { scope: "channels:read,chat:write" } } });
    expect(await slack.availability!(ws, actor.id)).toMatchObject({ available: true });
    const fetch = vi.fn().mockResolvedValueOnce(json({ ok: false, error: "token_revoked" }));
    await expect(slack.run({ workspaceId: ws, actor, fetch }, { channel: "C1", text: "x" })).rejects.toThrow(/Reconnect Slack/);
  });
});

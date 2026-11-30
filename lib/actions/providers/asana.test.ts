/** Asana actions: input validation, payloads against mocked HTTP (DB for the connection), errors. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ASANA_CLIENT_ID = "asana-client";
process.env.ASANA_CLIENT_SECRET = "asana-secret";

import { describeDb } from "@/lib/test-utils";
import { getAction, validateActionInput } from "../registry";
import { PermanentActionError, type ActionActor } from "../types";
import { parseAsanaTaskRef } from "./asana";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Asana action inputs", () => {
  it("are registered, external and need approval", () => {
    for (const type of ["asana.create_task", "asana.add_comment", "asana.complete_task"]) {
      const a = getAction(type)!;
      expect(a).toBeDefined();
      expect(a.external).toBe(true);
      expect(a.requiresApproval).toBe(true);
    }
  });
  it("parse task links and ids", () => {
    expect(parseAsanaTaskRef("1209876543210")).toBe("1209876543210");
    expect(parseAsanaTaskRef("https://app.asana.com/0/1200000000001/1209876543210")).toBe("1209876543210");
    expect(parseAsanaTaskRef("https://app.asana.com/0/1200000000001/1209876543210/f")).toBe("1209876543210");
    expect(parseAsanaTaskRef("https://app.asana.com/1/111/project/222/task/333")).toBe("333");
    expect(parseAsanaTaskRef("https://evil.example/0/1/2")).toBeNull();
    expect(parseAsanaTaskRef("../../tasks")).toBeNull();
  });
  it("validate inputs", () => {
    expect(validateActionInput("asana.create_task", { project: "Launch", name: "Write post", due_on: "2026-12-01", assignee: "ann@acme.test" }).ok).toBe(true);
    expect(validateActionInput("asana.create_task", { project: "Launch", name: "x", due_on: "next week" }).ok).toBe(false);
    expect(validateActionInput("asana.create_task", { project: "Launch", name: "x", assignee: "not an email" }).ok).toBe(false);
    expect(validateActionInput("asana.create_task", { project: "", name: "x" }).ok).toBe(false);
    expect(validateActionInput("asana.add_comment", { task: "123", text: "hi" }).ok).toBe(true);
    expect(validateActionInput("asana.add_comment", { task: "123/../../x", text: "hi" }).ok).toBe(false);
    expect(validateActionInput("asana.complete_task", { task: "123" })).toMatchObject({ ok: true, value: { completed: true } });
  });
  it("summaries say what will happen", () => {
    expect(getAction("asana.create_task")!.summarize({ project: "Launch", name: "Write post", due_on: "2026-12-01" })).toBe("Create an Asana task in Launch: “Write post”, due 2026-12-01");
    expect(getAction("asana.complete_task")!.summarize({ task: "https://app.asana.com/0/1/42", completed: true })).toBe("Complete Asana task 42");
  });
});

describeDb("Asana actions (mocked HTTP)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let actor: ActionActor;
  let other: ActionActor;

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `Asana act ${tag}`, slug: `asana-act-${tag}` } })).id;
    const u = await prisma.user.create({ data: { workspaceId: ws, email: `asana-${tag}@example.test`, role: "member" } });
    const o = await prisma.user.create({ data: { workspaceId: ws, email: `asana-o-${tag}@example.test`, role: "member" } });
    actor = { id: u.id, workspaceId: ws, email: u.email, name: null, roleId: null, workspaceRole: null };
    other = { ...actor, id: o.id, email: o.email };
    await prisma.source.create({
      data: { workspaceId: ws, userId: u.id, type: "asana", name: "Asana", accessToken: encrypt("asana_tok"), tokenExpiry: new Date(Date.now() + 3600_000), config: {} },
    });
  });
  afterAll(async () => {
    await prisma.source.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  const call = (fetch: ReturnType<typeof vi.fn>, i: number) => {
    const [url, init] = fetch.mock.calls[i] as [string, RequestInit];
    return { url: new URL(url), method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null };
  };

  it("asana.create_task resolves the project by name and creates the task as the actor", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ data: { workspaces: [{ gid: "w1" }] } }))
      .mockResolvedValueOnce(json({ data: [{ gid: "p9", name: "Launch" }, { gid: "p10", name: "Launch v2" }] }))
      .mockResolvedValueOnce(json({ data: { gid: "t1", name: "Write post", permalink_url: "https://app.asana.com/0/p9/t1" } }, 201));
    const out = await getAction("asana.create_task")!.run({ workspaceId: ws, actor, fetch }, { project: "launch", name: "Write post", notes: "Draft", assignee: "me", due_on: "2026-12-01" });
    expect(out).toEqual({ taskGid: "t1", name: "Write post", url: "https://app.asana.com/0/p9/t1", project: "Launch" });
    const typeahead = call(fetch, 1);
    expect(typeahead.url.pathname).toBe("/api/1.0/workspaces/w1/typeahead");
    expect(typeahead.url.searchParams.get("resource_type")).toBe("project");
    const create = call(fetch, 2);
    expect(create.method).toBe("POST");
    expect(create.url.pathname).toBe("/api/1.0/tasks");
    expect(create.auth).toBe("Bearer asana_tok");
    expect(create.body).toEqual({ data: { name: "Write post", projects: ["p9"], notes: "Draft", assignee: "me", due_on: "2026-12-01" } });
  });

  it("asana.add_comment posts a story on the task from a link", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ data: { gid: "s1" } }, 201));
    const out = await getAction("asana.add_comment")!.run({ workspaceId: ws, actor, fetch }, { task: "https://app.asana.com/0/5/777/f", text: "Done ✅" });
    expect(out).toEqual({ storyGid: "s1", taskGid: "777" });
    const c = call(fetch, 0);
    expect(c.url.pathname).toBe("/api/1.0/tasks/777/stories");
    expect(c.body).toEqual({ data: { text: "Done ✅" } });
  });

  it("asana.complete_task updates completion", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ data: { gid: "777", name: "Ship", completed: true, permalink_url: "u" } }));
    const out = await getAction("asana.complete_task")!.run({ workspaceId: ws, actor, fetch }, { task: "777", completed: true });
    expect(out).toMatchObject({ completed: true });
    const c = call(fetch, 0);
    expect(c.method).toBe("PUT");
    expect(c.url.pathname).toBe("/api/1.0/tasks/777");
    expect(c.body).toEqual({ data: { completed: true } });
  });

  it("maps missing write access, unknown tasks and missing connections to permanent errors", async () => {
    const forbidden = vi.fn().mockResolvedValue(json({ errors: [{ message: "Forbidden" }] }, 403));
    await expect(getAction("asana.complete_task")!.run({ workspaceId: ws, actor, fetch: forbidden }, { task: "777", completed: true })).rejects.toThrow(/reconnect Asana/i);
    const missing = vi.fn().mockResolvedValue(json({ errors: [{ message: "Not found" }] }, 404));
    await expect(getAction("asana.add_comment")!.run({ workspaceId: ws, actor, fetch: missing }, { task: "1", text: "x" })).rejects.toBeInstanceOf(PermanentActionError);
    await expect(getAction("asana.create_task")!.run({ workspaceId: ws, actor: other, fetch: missing }, { project: "1", name: "x" })).rejects.toBeInstanceOf(PermanentActionError);
    expect(await getAction("asana.create_task")!.availability!(ws, other.id)).toMatchObject({ available: false, reason: expect.stringMatching(/Connect Asana/) });
    expect(await getAction("asana.create_task")!.availability!(ws, actor.id)).toMatchObject({ available: true });
  });
});

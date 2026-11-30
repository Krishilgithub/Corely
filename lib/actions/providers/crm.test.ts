/** HubSpot and Salesforce actions: input validation, request payloads, and runs against mocked HTTP (DB for the connections). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.HUBSPOT_CLIENT_ID = "hs-client";
process.env.HUBSPOT_CLIENT_SECRET = "hs-secret";
process.env.SALESFORCE_CLIENT_ID = "sf-client";
process.env.SALESFORCE_CLIENT_SECRET = "sf-secret";
delete process.env.SALESFORCE_API_VERSION;

import { describeDb } from "@/lib/test-utils";
import { getAction, validateActionInput } from "../registry";
import { PermanentActionError, type ActionActor } from "../types";
import { notePayload, resolveDealStage, taskPayload, HUBSPOT_WRITE_SCOPES } from "./hubspot";
import { callBody, relationFields, resolveOpportunityStage, taskBody } from "./salesforce";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("CRM action definitions", () => {
  it("every CRM action needs approval and validates its input", () => {
    for (const type of ["hubspot.create_note", "hubspot.create_task", "hubspot.update_deal_stage", "salesforce.create_task", "salesforce.log_call", "salesforce.update_opportunity_stage"]) {
      const a = getAction(type)!;
      expect(a, type).toBeDefined();
      expect(a.external && a.requiresApproval).toBe(true);
    }
    expect(validateActionInput("hubspot.create_note", { recordType: "deal", recordId: "123", body: "Called" }).ok).toBe(true);
    expect(validateActionInput("hubspot.create_note", { recordType: "invoice", recordId: "123", body: "x" }).ok).toBe(false);
    expect(validateActionInput("hubspot.create_note", { recordType: "deal", recordId: "../1", body: "x" }).ok).toBe(false);
    expect(validateActionInput("hubspot.create_task", { subject: "Follow up", recordType: "deal" }).ok).toBe(false); // id missing
    expect(validateActionInput("hubspot.create_task", { subject: "Follow up", dueDate: "2026-12-01", priority: "HIGH" }).ok).toBe(true);
    expect(validateActionInput("hubspot.update_deal_stage", { dealId: "9", stage: "Closed won" }).ok).toBe(true);
    expect(validateActionInput("salesforce.create_task", { subject: "Send deck", relatedTo: "006000000000001AAA" }).ok).toBe(true);
    expect(validateActionInput("salesforce.create_task", { subject: "x", relatedTo: "006' OR 1=1" }).ok).toBe(false);
    expect(validateActionInput("salesforce.log_call", { subject: "Call", durationMinutes: "15" })).toMatchObject({ ok: true, value: { durationMinutes: 15 } });
    expect(validateActionInput("salesforce.update_opportunity_stage", { opportunityId: "001000000000001AAA", stage: "x" }).ok).toBe(false); // an account id
    expect(getAction("hubspot.update_deal_stage")!.summarize({ dealId: "9", stage: "Closed won" })).toBe("Move HubSpot deal 9 to stage “Closed won”");
  });

  it("builds HubSpot note and task payloads with HubSpot-defined associations", () => {
    const now = new Date("2026-11-30T10:00:00.000Z");
    expect(notePayload({ recordType: "deal", recordId: "9", body: "Hi" }, "10", now)).toEqual({
      properties: { hs_timestamp: "2026-11-30T10:00:00.000Z", hs_note_body: "Hi", hubspot_owner_id: "10" },
      associations: [{ to: { id: "9" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] }],
    });
    expect(notePayload({ recordType: "contact", recordId: "1", body: "x" }, null, now).associations[0].types[0].associationTypeId).toBe(202);
    const task = taskPayload({ subject: "Follow up", dueDate: "2026-12-01", priority: "HIGH", recordType: "company", recordId: "5" }, null, now);
    expect(task.properties).toEqual({ hs_timestamp: "2026-12-01T12:00:00.000Z", hs_task_subject: "Follow up", hs_task_status: "NOT_STARTED", hs_task_type: "TODO", hs_task_priority: "HIGH" });
    expect(task.associations![0].types[0].associationTypeId).toBe(192);
    expect(taskPayload({ subject: "x" }, null, now).associations).toBeUndefined();
    expect(resolveDealStage({ id: "default", label: "Sales", stages: [{ id: "closedwon", label: "Closed won" }] }, "closed WON")).toEqual({ id: "closedwon", label: "Closed won" });
    expect(HUBSPOT_WRITE_SCOPES).toEqual(["crm.objects.contacts.write", "crm.objects.deals.write"]);
  });

  it("builds Salesforce task and call bodies (Who for contacts/leads, What otherwise)", () => {
    expect(relationFields("003000000000001AAA")).toEqual({ WhoId: "003000000000001AAA" });
    expect(relationFields("00Q000000000001AAA")).toEqual({ WhoId: "00Q000000000001AAA" });
    expect(relationFields("006000000000001AAA")).toEqual({ WhatId: "006000000000001AAA" });
    expect(taskBody({ subject: "Send deck", dueDate: "2026-12-01", relatedTo: "001000000000001AAA" })).toEqual({
      Subject: "Send deck", Status: "Not Started", Priority: "Normal", ActivityDate: "2026-12-01", WhatId: "001000000000001AAA",
    });
    expect(callBody({ subject: "Pricing", notes: "Went well", callType: "Outbound", durationMinutes: 12.5, relatedTo: "003000000000001AAA" }, new Date("2026-11-30T10:00:00Z"))).toEqual({
      Subject: "Pricing", TaskSubtype: "Call", Type: "Call", Status: "Completed", ActivityDate: "2026-11-30", Description: "Went well", CallType: "Outbound", CallDurationInSeconds: 750, WhoId: "003000000000001AAA",
    });
    const stages = [{ value: "Closed Won", label: "Closed Won", active: true }, { value: "Old", label: "Old stage", active: false }];
    expect(resolveOpportunityStage(stages, "closed won")).toBe("Closed Won");
    expect(resolveOpportunityStage(stages, "Old")).toBeNull();
  });
});

describeDb("HubSpot and Salesforce actions (mocked HTTP)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let actor: ActionActor;
  let other: ActionActor;

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `CRM ${tag}`, slug: `crm-${tag}` } })).id;
    const u = await prisma.user.create({ data: { workspaceId: ws, email: `crm-${tag}@example.test`, role: "member" } });
    const o = await prisma.user.create({ data: { workspaceId: ws, email: `crm-o-${tag}@example.test`, role: "member" } });
    actor = { id: u.id, workspaceId: ws, email: u.email, name: null, roleId: null, workspaceRole: null };
    other = { ...actor, id: o.id, email: o.email };
    await prisma.source.create({
      data: { workspaceId: ws, userId: u.id, type: "hubspot", name: "HubSpot", accessToken: encrypt("hs-token"), tokenExpiry: new Date(Date.now() + 3600_000), config: { hubspotPortalId: "777", scopes: ["oauth", ...HUBSPOT_WRITE_SCOPES] } },
    });
    await prisma.source.create({
      data: { workspaceId: ws, userId: u.id, type: "salesforce", name: "Acme", accessToken: encrypt("sf-token"), config: { salesforceOrgId: "00D000000000001AAA", instanceUrl: "https://acme.my.salesforce.com" } },
    });
  });
  afterAll(async () => {
    await prisma.source.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  it("hubspot.create_note attributes the note to the actor's HubSpot owner and associates the record", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ results: [{ id: "10", email: actor.email }] }))
      .mockResolvedValueOnce(json({ id: "555" }, 201));
    const out = await getAction("hubspot.create_note")!.run({ workspaceId: ws, actor, fetch }, { recordType: "deal", recordId: "9", body: "Spoke with legal" });
    expect(out).toEqual({ noteId: "555", recordType: "deal", recordId: "9" });
    expect(fetch.mock.calls[0][0]).toBe(`https://api.hubapi.com/crm/v3/owners?email=${encodeURIComponent(actor.email)}&limit=1`);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://api.hubapi.com/crm/v3/objects/notes");
    expect(init.headers.Authorization).toBe("Bearer hs-token");
    const body = JSON.parse(init.body);
    expect(body.properties).toMatchObject({ hs_note_body: "Spoke with legal", hubspot_owner_id: "10" });
    expect(body.associations[0]).toEqual({ to: { id: "9" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 214 }] });
  });

  it("hubspot.update_deal_stage resolves the stage label within the deal's pipeline", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ id: "9", properties: { pipeline: "p2", dealstage: "s1", dealname: "Acme" } }))
      .mockResolvedValueOnce(json({ id: "p2", label: "Enterprise", stages: [{ id: "s1", label: "Discovery" }, { id: "s9", label: "Closed won" }] }))
      .mockResolvedValueOnce(json({ id: "9", properties: { dealstage: "s9" } }));
    const out = await getAction("hubspot.update_deal_stage")!.run({ workspaceId: ws, actor, fetch }, { dealId: "9", stage: "closed won" });
    expect(out).toMatchObject({ dealId: "9", from: "s1", stageId: "s9", stage: "Closed won" });
    expect(fetch.mock.calls[1][0]).toBe("https://api.hubapi.com/crm/v3/pipelines/deals/p2");
    expect(fetch.mock.calls[2][1].method).toBe("PATCH");
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ properties: { dealstage: "s9" } });

    const unknown = vi.fn()
      .mockResolvedValueOnce(json({ id: "9", properties: { pipeline: "p2" } }))
      .mockResolvedValueOnce(json({ id: "p2", label: "Enterprise", stages: [{ id: "s1", label: "Discovery" }] }));
    await expect(getAction("hubspot.update_deal_stage")!.run({ workspaceId: ws, actor, fetch: unknown }, { dealId: "9", stage: "Nope" })).rejects.toThrow(/Stages: Discovery/);
  });

  it("a HubSpot 403 asks to reconnect for write access", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ results: [] }))
      .mockResolvedValueOnce(json({ status: "error", category: "MISSING_SCOPES", message: "missing" }, 403));
    await expect(getAction("hubspot.create_task")!.run({ workspaceId: ws, actor, fetch }, { subject: "x" })).rejects.toThrow(/reconnect HubSpot/);
  });

  it("salesforce.log_call creates a completed call task as the actor; others must connect their own account", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ id: "00T000000000009AAA", success: true }, 201));
    const out = await getAction("salesforce.log_call")!.run({ workspaceId: ws, actor, fetch }, { subject: "Pricing", relatedTo: "006000000000001AAA" });
    expect(out).toEqual({ taskId: "00T000000000009AAA", url: "https://acme.my.salesforce.com/lightning/r/Task/00T000000000009AAA/view" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://acme.my.salesforce.com/services/data/v62.0/sobjects/Task");
    expect(init.headers.Authorization).toBe("Bearer sf-token");
    expect(JSON.parse(init.body)).toMatchObject({ Subject: "Pricing", TaskSubtype: "Call", Status: "Completed", WhatId: "006000000000001AAA" });

    await expect(getAction("salesforce.create_task")!.run({ workspaceId: ws, actor: other, fetch: vi.fn() }, { subject: "x" })).rejects.toBeInstanceOf(PermanentActionError);
    expect(await getAction("salesforce.create_task")!.availability!(ws, other.id)).toMatchObject({ available: false });
    expect(await getAction("salesforce.create_task")!.availability!(ws, actor.id)).toMatchObject({ available: true });
    // HubSpot falls back to the workspace's connection (app-level install).
    expect(await getAction("hubspot.create_note")!.availability!(ws, other.id)).toMatchObject({ available: true });
  });

  it("salesforce.update_opportunity_stage validates against the org's active stages", async () => {
    const describe = json({ fields: [{ name: "StageName", picklistValues: [{ value: "Closed Won", label: "Closed Won", active: true }, { value: "Prospecting", label: "Prospecting", active: true }] }] });
    const fetch = vi.fn()
      .mockResolvedValueOnce(describe)
      .mockResolvedValueOnce(json({ Name: "Acme renewal", StageName: "Prospecting" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const out = await getAction("salesforce.update_opportunity_stage")!.run({ workspaceId: ws, actor, fetch }, { opportunityId: "006000000000001AAA", stage: "closed won" });
    expect(out).toEqual({ opportunityId: "006000000000001AAA", name: "Acme renewal", from: "Prospecting", stage: "Closed Won" });
    expect(fetch.mock.calls[2][1].method).toBe("PATCH");
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ StageName: "Closed Won" });

    const bad = vi.fn().mockResolvedValueOnce(json({ fields: [{ name: "StageName", picklistValues: [{ value: "Prospecting", label: "Prospecting", active: true }] }] }));
    await expect(getAction("salesforce.update_opportunity_stage")!.run({ workspaceId: ws, actor, fetch: bad }, { opportunityId: "006000000000001AAA", stage: "Won" })).rejects.toThrow(/Stages: Prospecting/);

    const denied = vi.fn().mockResolvedValueOnce(json([{ errorCode: "INSUFFICIENT_ACCESS", message: "no" }], 403));
    await expect(getAction("salesforce.create_task")!.run({ workspaceId: ws, actor, fetch: denied }, { subject: "x" })).rejects.toThrow(/isn't allowed/);
  });
});

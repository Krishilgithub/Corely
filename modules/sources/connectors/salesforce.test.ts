import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createHmac, randomBytes } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.SALESFORCE_CLIENT_ID = "sf-client";
process.env.SALESFORCE_CLIENT_SECRET = "sf-secret";
delete process.env.SALESFORCE_API_VERSION;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { runSalesforceSync, readSalesforceCursor } from "./salesforce";
import { salesforceClientForSource, SalesforceAuthError } from "./salesforce-client";
import { OBJECT_FIELDS, type SalesforceObject } from "./salesforce-render";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ORG = "00D000000000001AAA";
const JANE = "005000000000001AAA";
const OLD = "https://old.my.salesforce.com";
const NEW = "https://new.my.salesforce.com";
const V = "/services/data/v62.0";
const RELATION: Record<string, string> = { OwnerId: "Owner", AccountId: "Account", WhatId: "What", WhoId: "Who", ParentId: "Parent", ContactId: "Contact" };

type Rec = Record<string, unknown>;

function fakeSalesforce() {
  const owner = { OwnerId: JANE, Owner: { Name: "Jane Doe", Email: "jane@acme.test" } };
  const state = {
    valid: new Set(["sf-old"]),
    refreshes: 0,
    models: { Account: "Read", Opportunity: "Private", Task: "ControlledByParent" } as Record<string, string>,
    records: {
      Account: [{ Id: "001000000000001AAA", Name: "Acme Inc", Industry: "Manufacturing", SystemModstamp: "2026-11-01T00:00:00.000+0000", ...owner }],
      Opportunity: [
        { Id: "006000000000001AAA", Name: "Acme renewal", StageName: "Negotiation/Review", Amount: 120000, CloseDate: "2026-12-31", Account: { Name: "Acme Inc" }, SystemModstamp: "2026-11-01T00:00:00.000+0000", ...owner },
        { Id: "006000000000002AAA", Name: "Globex pilot", StageName: "Prospecting", SystemModstamp: "2026-11-02T00:00:00.000+0000", ...owner },
        { Id: "006000000000003AAA", Name: "Initech expansion", StageName: "Closed Won", IsWon: true, IsClosed: true, SystemModstamp: "2026-11-03T00:00:00.000+0000", ...owner },
      ],
      Task: [
        { Id: "00T000000000001AAA", Subject: "Pricing call", TaskSubtype: "Call", What: { Name: "Acme renewal", Type: "Opportunity" }, AccountId: "001000000000001AAA", Account: { Name: "Acme Inc", OwnerId: JANE, Owner: { Email: "jane@acme.test" } }, SystemModstamp: "2026-11-02T00:00:00.000+0000", ...owner },
        { Id: "00T000000000002AAA", Subject: "Send deck", What: { Name: "Acme Inc", Type: "Account" }, SystemModstamp: "2026-11-02T00:00:00.000+0000", ...owner },
      ],
      ContentNote: [{ Id: "069000000000001AAA", Title: "Kickoff notes", TextPreview: "short", SystemModstamp: "2026-11-02T00:00:00.000+0000", ...owner }],
    } as Record<string, Rec[]>,
    deleted: {} as Record<string, string[]>,
    queries: [] as string[],
    hosts: [] as string[],
  };
  const describe = (object: SalesforceObject, extra: { replicateable?: boolean; drop?: string[] } = {}) => ({
    name: object,
    replicateable: extra.replicateable ?? true,
    fields: [
      ...new Set(OBJECT_FIELDS[object].filter(f => !f.includes(".") && !(extra.drop ?? []).includes(f)).concat("SystemModstamp")),
    ].map(name => ({ name, relationshipName: RELATION[name] ?? null })),
  });

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/services/oauth2/token") {
      const params = new URLSearchParams(String(init?.body));
      if (url.origin !== "https://login.salesforce.com" || params.get("refresh_token") !== "sf-refresh") return json({ error: "invalid_grant" }, 400);
      state.refreshes++;
      state.valid.add("sf-new");
      const id = `https://login.salesforce.com/id/${ORG}/${JANE}`;
      const issued_at = String(Date.now());
      return json({ access_token: "sf-new", instance_url: NEW, id, issued_at, signature: createHmac("sha256", "sf-secret").update(`${id}${issued_at}`).digest("base64") });
    }
    const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (!state.valid.has(auth)) return json([{ errorCode: "INVALID_SESSION_ID", message: "Session expired or invalid" }], 401);
    state.hosts.push(url.origin);
    const path = url.pathname;

    if (path === `${V}/sobjects`) return json({ sobjects: ["Account", "Opportunity", "Task", "ContentNote"].map(name => ({ name, queryable: true })) });
    let m = path.match(/^\/services\/data\/v62\.0\/sobjects\/(\w+)\/describe$/);
    if (m) {
      const object = m[1] as SalesforceObject;
      return json(describe(object, { replicateable: object !== "ContentNote", drop: object === "Opportunity" ? ["CurrencyIsoCode"] : [] }));
    }
    m = path.match(/^\/services\/data\/v62\.0\/sobjects\/ContentNote\/(\w+)\/Content$/);
    if (m) return new Response("<p>Full <b>kickoff</b> notes</p>", { status: 200, headers: { "content-type": "text/html" } });
    m = path.match(/^\/services\/data\/v62\.0\/sobjects\/(\w+)\/deleted\/$/);
    if (m) return json({ deletedRecords: (state.deleted[m[1]] ?? []).map(id => ({ id, deletedDate: "2026-11-05T00:00:00.000+0000" })), latestDateCovered: url.searchParams.get("end") });
    if (path.startsWith(`${V}/query/next-`)) {
      // queryMore: the second page of opportunities.
      return json({ totalSize: 3, done: true, records: state.records.Opportunity.slice(2) });
    }
    if (path === `${V}/query`) {
      const q = url.searchParams.get("q") ?? "";
      state.queries.push(q);
      if (q.includes("FROM EntityDefinition")) return json({ totalSize: 3, done: true, records: Object.entries(state.models).map(([QualifiedApiName, InternalSharingModel]) => ({ QualifiedApiName, InternalSharingModel })) });
      if (q.includes("FROM ContentDocumentLink")) {
        return json({ totalSize: 1, done: true, records: [{ ContentDocumentId: "069000000000001AAA", LinkedEntityId: "001000000000001AAA", LinkedEntity: { Type: "Account", Name: "Acme Inc" } }] });
      }
      const object = q.match(/FROM (\w+)/)![1];
      const since = q.match(/SystemModstamp >= (\S+)/)?.[1];
      const all = (state.records[object] ?? []).filter(r => !since || Date.parse(String(r.SystemModstamp).replace("+0000", "Z")) >= Date.parse(since));
      if (q.startsWith("SELECT Id FROM")) return json({ totalSize: all.length, done: true, records: all.map(r => ({ Id: r.Id })) });
      if (object === "Opportunity" && all.length > 2) {
        return json({ totalSize: all.length, done: false, nextRecordsUrl: `${V}/query/next-01gD-2000`, records: all.slice(0, 2) });
      }
      return json({ totalSize: all.length, done: true, records: all });
    }
    return json([{ errorCode: "NOT_FOUND", message: `unexpected ${path}` }], 404);
  };
  return { fetch: fetchImpl as typeof fetch, state };
}

describeDb("Salesforce connector (Postgres, Salesforce API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let sf: ReturnType<typeof fakeSalesforce>;
  const sleep = async () => {};
  let now = new Date("2026-11-10T00:00:00.000Z");
  const clock = () => now;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("salesforce");
    sf = fakeSalesforce();
    await prisma.source.update({
      where: { id: fx.source.id },
      data: {
        accessToken: encrypt("sf-old"),
        refreshToken: encrypt("sf-refresh"),
        config: { salesforceOrgId: ORG, instanceUrl: OLD, loginUrl: "https://login.salesforce.com" },
      },
    });
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });

  async function run(trigger: "connect" | "schedule" | "manual") {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runSalesforceSync(fx.source.id, { runId: r.id, trigger }, { fetch: sf.fetch, sleep, clock, continueLater: async () => {} });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const cursor = async () => readSalesforceCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);

  it("refreshes on INVALID_SESSION_ID and moves to the new instance URL", async () => {
    sf.state.valid.delete("sf-old"); // the session timed out
    const client = await salesforceClientForSource(fx.source.id, { fetch: sf.fetch, sleep });
    await client.request("GET", `${client.base}/sobjects`);
    expect(sf.state.refreshes).toBe(1);
    expect(client.instanceUrl()).toBe(NEW);
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(source.accessToken!)).toBe("sf-new");
    expect(decrypt(source.refreshToken!)).toBe("sf-refresh"); // no rotation: kept
    expect((source.config as { instanceUrl: string }).instanceUrl).toBe(NEW);
    expect(sf.state.hosts.at(-1)).toBe(NEW);
  });

  it("indexes every object via SOQL + queryMore with describe-filtered fields and maps sharing to access", async () => {
    expect(await run("connect")).toEqual({ status: "succeeded" });
    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual([
      "salesforce-account-001000000000001AAA",
      "salesforce-contentnote-069000000000001AAA",
      "salesforce-opportunity-006000000000001AAA",
      "salesforce-opportunity-006000000000002AAA",
      "salesforce-opportunity-006000000000003AAA",
      "salesforce-task-00T000000000001AAA",
      "salesforce-task-00T000000000002AAA",
    ]);
    const oppQuery = sf.state.queries.find(q => q.includes("FROM Opportunity"))!;
    expect(oppQuery).not.toContain("CurrencyIsoCode"); // not in this org's describe
    expect(oppQuery).toMatch(/ORDER BY SystemModstamp ASC, Id ASC$/);

    const opp = all.find(d => d.externalId.endsWith("006000000000001AAA"))!;
    expect(opp.title).toBe("Opportunity: Acme renewal");
    expect(opp.url).toBe(`${NEW}/lightning/r/Opportunity/006000000000001AAA/view`);
    expect(opp.rawContent).toContain("Stage: Negotiation/Review");
    expect(opp.rawContent).toContain("Amount: 120,000");
    // Opportunity OWD Private → owner only.
    expect(opp.aclMode).toBe("restricted");
    expect(opp.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort()).toEqual(["email::jane@acme.test", `external_user:salesforce:${ORG}:${JANE}`]);
    // Account OWD Read → source; a task on a private opportunity is restricted, one on a public account is not.
    expect(all.find(d => d.externalId.startsWith("salesforce-account-"))!.aclMode).toBe("source");
    expect(all.find(d => d.externalId.endsWith("00T000000000001AAA"))!.aclMode).toBe("restricted");
    expect(all.find(d => d.externalId.endsWith("00T000000000002AAA"))!.aclMode).toBe("source");
    const note = all.find(d => d.externalId.startsWith("salesforce-contentnote-"))!;
    expect(note.rawContent).toContain("Full kickoff notes");
    expect(note.rawContent).toContain("Related to: Account: Acme Inc");
    expect(note.aclMode).toBe("source");

    const c = await cursor();
    expect(c.passes.Opportunity?.since).toBe("2026-11-03T00:00:00.000Z");
    expect(c.deleted?.Opportunity).toBe(now.toISOString());
    expect(c.unavailable).toEqual(expect.arrayContaining(["Contact", "Case", "Lead", "Event", "Note", "Knowledge__kav"]));
  });

  it("incremental runs filter by SystemModstamp and remove records from getDeleted", async () => {
    sf.state.queries.length = 0;
    now = new Date("2026-11-10T00:30:00.000Z");
    sf.state.deleted.Opportunity = ["006000000000002AAA"];
    embed.mockClear();
    await run("schedule");
    expect(sf.state.queries.find(q => q.includes("FROM Opportunity"))).toContain("WHERE SystemModstamp >= 2026-11-03T00:00:00Z");
    expect(embed).not.toHaveBeenCalled(); // boundary records are unchanged
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).not.toContain("salesforce-opportunity-006000000000002AAA");
    expect((await cursor()).deleted?.Opportunity).toBe("2026-11-10T00:30:00.000Z");
  });

  it("re-applies access when the org-wide default changes", async () => {
    sf.state.models.Opportunity = "Read";
    now = new Date("2026-11-10T01:00:00.000Z");
    await run("schedule");
    const opp = (await docs()).find(d => d.externalId.endsWith("006000000000001AAA"))!;
    expect(opp.aclMode).toBe("source");
    expect(opp.access).toHaveLength(0);
  });

  it("reconciles by listing ids when getDeleted's window has lapsed", async () => {
    sf.state.records.Account = [];
    now = new Date("2026-12-20T00:00:00.000Z");
    await run("schedule");
    expect((await docs()).map(d => d.externalId)).not.toContain("salesforce-account-001000000000001AAA");
    expect(sf.state.queries).toContain("SELECT Id FROM Account");
  });

  it("asks to reconnect when the refresh token is revoked", async () => {
    sf.state.valid.clear();
    await prisma.source.update({ where: { id: fx.source.id }, data: { refreshToken: encrypt("revoked") } });
    const client = await salesforceClientForSource(fx.source.id, { fetch: sf.fetch, sleep });
    await expect(client.query("SELECT Id FROM Account")).rejects.toBeInstanceOf(SalesforceAuthError);
  });
});

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.HUBSPOT_CLIENT_ID = "hs-client";
process.env.HUBSPOT_CLIENT_SECRET = "hs-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { runHubSpotSync, readHubSpotCursor } from "./hubspot";
import { HubSpotAuthError, hubspotClientForSource, HUBSPOT_TOKEN_URL } from "./hubspot-client";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Rec = { id: string; properties: Record<string, string | null> };

function fakeHubSpot() {
  const T = (s: string) => `2026-10-0${s}T00:00:00.000Z`;
  const state = {
    valid: new Set(["hs-old"]),
    refreshes: 0,
    owners: [
      { id: "10", email: "jane@acme.test", firstName: "Jane", lastName: "Doe", userId: 501, teams: [{ id: "t1" }] },
      { id: "11", email: "sam@acme.test", firstName: "Sam", lastName: "Lee", userId: 502, teams: [{ id: "t1" }] },
    ] as Array<Record<string, unknown>>,
    records: {
      deals: [
        { id: "1", properties: { dealname: "Acme renewal", pipeline: "default", dealstage: "contractsent", amount: "12000", closedate: "2026-12-31T00:00:00Z", hubspot_owner_id: "10", hs_lastmodifieddate: T("1") } },
        { id: "2", properties: { dealname: "Unowned deal", pipeline: "default", dealstage: "contractsent", hs_lastmodifieddate: T("2") } },
        { id: "3", properties: { dealname: "Globex pilot", pipeline: "default", dealstage: "contractsent", hubspot_owner_id: "11", hs_lastmodifieddate: T("3") } },
      ] as Rec[],
      companies: [{ id: "50", properties: { name: "Acme Inc", domain: "acme.test", hs_lastmodifieddate: T("1") } }] as Rec[],
      contacts: [{ id: "60", properties: { firstname: "John", lastname: "Smith", email: "john@acme.test", lastmodifieddate: T("1") } }] as Rec[],
      notes: [{ id: "70", properties: { hs_note_body: "<p>Legal approved the MSA</p>", hs_timestamp: T("1"), hubspot_owner_id: "10", hs_lastmodifieddate: T("1") } }] as Rec[],
      emails: [] as Rec[],
      calls: [] as Rec[],
      meetings: [] as Rec[],
      tickets: [] as Rec[],
    } as Record<string, Rec[]>,
    archived: { contacts: [] as string[] } as Record<string, string[]>,
    assoc: {
      "deals>companies": { "1": ["50"] },
      "deals>notes": { "1": ["70"] },
      "deals>contacts": { "1": ["60"] },
      "notes>deals": { "70": ["1"] },
    } as Record<string, Record<string, string[]>>,
    searches: [] as Array<{ kind: string; body: Record<string, unknown> }>,
  };

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    if (url.toString() === HUBSPOT_TOKEN_URL) {
      const params = new URLSearchParams(String(init?.body));
      if (params.get("grant_type") !== "refresh_token" || params.get("refresh_token") !== "hs-refresh" || params.get("client_secret") !== "hs-secret") {
        return json({ status: "BAD_REFRESH_TOKEN" }, 400);
      }
      state.refreshes++;
      const token = `hs-new-${state.refreshes}`;
      state.valid.add(token);
      return json({ access_token: token, refresh_token: "hs-refresh", expires_in: 1800 });
    }
    const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (!state.valid.has(auth)) return json({ status: "error", category: "EXPIRED_AUTHENTICATION", message: "expired" }, 401);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const path = url.pathname;

    if (path === "/crm/v3/owners") return json({ results: url.searchParams.get("archived") === "true" ? [] : state.owners });
    if (path === "/crm/v3/pipelines/deals") {
      return json({ results: [{ id: "default", label: "Sales Pipeline", stages: [{ id: "contractsent", label: "Contract sent", metadata: { probability: "0.9" } }] }] });
    }
    if (path === "/crm/v3/pipelines/tickets") return json({ status: "error", category: "MISSING_SCOPES", message: "missing tickets" }, 403);

    let m = path.match(/^\/crm\/v3\/objects\/(\w+)\/search$/);
    if (m && method === "POST") {
      const kind = m[1];
      state.searches.push({ kind, body });
      const filter = (body.filterGroups as Array<{ filters: Array<{ propertyName: string; value: string }> }>)[0]?.filters[0];
      const prop = (body.sorts as Array<{ propertyName: string }>)[0].propertyName;
      const all = (state.records[kind] ?? [])
        .filter(r => !filter || Date.parse(r.properties[prop]!) >= Number(filter.value))
        .sort((a, b) => Date.parse(a.properties[prop]!) - Date.parse(b.properties[prop]!));
      const start = Number(body.after ?? 0);
      const pageSize = 2; // small pages exercise the cursor
      const results = all.slice(start, start + pageSize);
      return json({ total: all.length, results, ...(all.length > start + pageSize ? { paging: { next: { after: String(start + pageSize) } } } : {}) });
    }
    m = path.match(/^\/crm\/v3\/objects\/(\w+)\/batch\/read$/);
    if (m) {
      const ids = (body.inputs as Array<{ id: string }>).map(i => i.id);
      const results = (state.records[m[1]] ?? []).filter(r => ids.includes(r.id));
      return json({ status: "COMPLETE", results }, results.length === ids.length ? 200 : 207);
    }
    m = path.match(/^\/crm\/v4\/associations\/(\w+)\/(\w+)\/batch\/read$/);
    if (m) {
      const map = state.assoc[`${m[1]}>${m[2]}`] ?? {};
      const ids = (body.inputs as Array<{ id: string }>).map(i => i.id);
      return json({ results: ids.filter(id => map[id]).map(id => ({ from: { id }, to: map[id].map(t => ({ toObjectId: Number(t), associationTypes: [] })) })) });
    }
    m = path.match(/^\/crm\/v3\/objects\/(\w+)$/);
    if (m && url.searchParams.get("archived") === "true") {
      return json({ results: (state.archived[m[1]] ?? []).map(id => ({ id, archived: true })) });
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  };
  return { fetch: fetchImpl as typeof fetch, state, T };
}

describeDb("HubSpot connector (Postgres, HubSpot API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let hs: ReturnType<typeof fakeHubSpot>;
  const sleep = async () => {};
  const continueLater = vi.fn(async () => {});

  beforeAll(async () => {
    fx = await createWorkspaceFixture("hubspot");
    hs = fakeHubSpot();
    await prisma.source.update({
      where: { id: fx.source.id },
      data: {
        accessToken: encrypt("hs-old"),
        refreshToken: encrypt("hs-refresh"),
        tokenExpiry: new Date(Date.now() - 60_000), // expired: the first call refreshes
        config: { hubspotPortalId: "777", scopes: ["oauth", "crm.objects.deals.read", "tickets"] },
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

  async function run(trigger: "connect" | "schedule" | "manual" | "webhook", hint?: unknown, budgetMs?: number) {
    const r = await startSyncRun({ sourceId: fx.source.id, trigger });
    const result = await runHubSpotSync(fx.source.id, { runId: r.id, trigger, hint }, { fetch: hs.fetch, sleep, continueLater, budgetMs });
    await finishSyncRun(r.id, { status: (result && result.status) || "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });
  const cursor = async () => readHubSpotCursor((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor);

  it("refreshes the expired token, indexes every page as readable documents, and skips kinds without scope", async () => {
    const result = await run("connect");
    expect(result).toEqual({ status: "succeeded" });
    expect(hs.state.refreshes).toBe(1);
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(source.accessToken!)).toBe("hs-new-1");
    expect(source.tokenExpiry!.getTime()).toBeGreaterThan(Date.now() + 20 * 60_000);

    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual([
      "hubspot-companies-50",
      "hubspot-contacts-60",
      "hubspot-deals-1",
      "hubspot-deals-2",
      "hubspot-deals-3",
      "hubspot-notes-70",
    ]);
    const deal = all.find(d => d.externalId === "hubspot-deals-1")!;
    expect(deal.title).toBe("Deal: Acme renewal");
    expect(deal.url).toBe("https://app.hubspot.com/contacts/777/record/0-3/1");
    expect(deal.rawContent).toContain("Stage: Contract sent (90% probability)");
    expect(deal.rawContent).toContain("Owner: Jane Doe (jane@acme.test)");
    expect(deal.rawContent).toContain("Companies: Acme Inc");
    expect(deal.rawContent).toContain("Contacts: John Smith (john@acme.test)");
    expect(deal.rawContent).toContain("Legal approved the MSA");
    expect(deal.sourceUpdatedAt?.toISOString()).toBe(hs.T("1"));
    const note = all.find(d => d.externalId === "hubspot-notes-70")!;
    expect(note.title).toBe("Note on Acme renewal (2026-10-01)");

    // Owned → owner + team (emails and HubSpot user ids); unowned → source.
    expect(deal.aclMode).toBe("restricted");
    expect(deal.access.map(a => `${a.principalType}:${a.provider}:${a.principalId}`).sort()).toEqual(
      ["email::jane@acme.test", "email::sam@acme.test", "external_user:hubspot:501", "external_user:hubspot:502"]
    );
    expect(all.find(d => d.externalId === "hubspot-deals-2")!.aclMode).toBe("source");

    const c = await cursor();
    expect(c.passes.deals?.since).toBe(String(Date.parse(hs.T("3"))));
    expect(c.passes.deals?.after).toBeUndefined();
    expect(c.skipped).toContain("tickets");
    // Paging advanced `since` (GTE filter) rather than offset paging.
    const dealSearches = hs.state.searches.filter(s => s.kind === "deals");
    expect(dealSearches).toHaveLength(2);
    expect(dealSearches[1].body.after).toBeUndefined();
    expect(dealSearches[1].body.filterGroups).toEqual([{ filters: [{ propertyName: "hs_lastmodifieddate", operator: "GTE", value: String(Date.parse(hs.T("2"))) }] }]);
    expect(hs.state.searches.find(s => s.kind === "contacts")!.body.sorts).toEqual([{ propertyName: "lastmodifieddate", direction: "ASCENDING" }]);
  });

  it("incremental runs only re-index changed records, and the archived listing removes archived ones", async () => {
    hs.state.searches.length = 0;
    hs.state.records.deals[1] = { id: "2", properties: { ...hs.state.records.deals[1].properties, dealname: "Renamed deal", hs_lastmodifieddate: "2026-10-05T00:00:00.000Z" } };
    hs.state.records.contacts = [];
    hs.state.archived.contacts = ["60"];
    await run("manual");
    // Only the renamed deal was embedded again.
    expect(embed).toHaveBeenCalledTimes(1);
    const all = await docs();
    expect(all.find(d => d.externalId === "hubspot-deals-2")!.title).toBe("Deal: Renamed deal");
    expect(all.map(d => d.externalId)).not.toContain("hubspot-contacts-60");
    // Starts a few minutes before the saved cursor (search indexing lag).
    const first = hs.state.searches.find(s => s.kind === "deals")!;
    const since = Number((first.body.filterGroups as Array<{ filters: Array<{ value: string }> }>)[0].filters[0].value);
    expect(since).toBe(Date.parse(hs.T("3")) - 5 * 60_000);
    expect((await cursor()).archived?.checkedAt).toBeTruthy();
  });

  it("webhook hints re-read named records and delete ones HubSpot no longer has", async () => {
    const gone = await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "hubspot-deals-404", title: "Gone", indexStatus: "indexed" } });
    hs.state.records.deals[2].properties.dealname = "Globex pilot (renamed, same timestamp)";
    await run("webhook", { provider: "hubspot", objects: { deals: ["3", "404"] } });
    const all = await docs();
    expect(all.find(d => d.id === gone.id)).toBeUndefined();
    expect(all.find(d => d.externalId === "hubspot-deals-3")!.title).toBe("Deal: Globex pilot (renamed, same timestamp)");
  });

  it("re-applies access when an owner's team membership changes", async () => {
    hs.state.owners[1] = { ...hs.state.owners[1], teams: [] }; // Sam leaves team t1
    await run("schedule");
    const deal = (await docs()).find(d => d.externalId === "hubspot-deals-1")!;
    expect(deal.access.map(a => a.principalId).sort()).toEqual(["501", "jane@acme.test"]);
  });

  it("stops at the time budget with the cursor saved and queues a continuation", async () => {
    continueLater.mockClear();
    const result = await run("schedule", undefined, -1);
    expect(result).toMatchObject({ status: "partial" });
    expect(continueLater).toHaveBeenCalledTimes(1);
  });

  it("refreshes on a 401 and retries; a refused refresh asks to reconnect", async () => {
    hs.state.valid.clear();
    const client = await hubspotClientForSource(fx.source.id, { fetch: hs.fetch, sleep });
    await expect(client.request("GET", "/crm/v3/owners?limit=1&archived=false")).resolves.toMatchObject({ results: expect.any(Array) });
    expect(hs.state.refreshes).toBe(2);

    hs.state.valid.clear();
    await prisma.source.update({ where: { id: fx.source.id }, data: { refreshToken: encrypt("revoked") } });
    const revoked = await hubspotClientForSource(fx.source.id, { fetch: hs.fetch, sleep });
    await expect(revoked.request("GET", "/crm/v3/owners")).rejects.toBeInstanceOf(HubSpotAuthError);
  });
});

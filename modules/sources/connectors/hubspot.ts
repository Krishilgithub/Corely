/**
 * HubSpot connector (CON-19, with CON-02/05/06/13).
 *
 * Indexes companies, contacts, deals, tickets and the notes, emails, calls and meetings logged on them,
 * each as one readable document ("Deal: Acme renewal" with stage, amount, close date, owner, last
 * activity, companies, contacts and the latest related notes). Rendering and access mapping live in
 * hubspot-render.ts; API access and token refresh in hubspot-client.ts.
 *
 * Sync model (Source.syncCursor, see HubSpotCursor):
 *  - One pass per kind through the CRM search API, sorted by the last-modified property ascending and
 *    filtered `>= since`. After every page `since` moves to the last record's timestamp, so a run that
 *    hits its time budget resumes where it stopped, and the search API's 10,000-result window never
 *    matters. `after` paging is used only while a page made no progress (many records sharing one
 *    timestamp, e.g. an import). Each run starts a few minutes before `since` because search indexing
 *    lags writes by seconds. Records whose stored document already has their timestamp are skipped.
 *  - Deletions: webhooks remove records at once (app/api/webhooks/hubspot). Once a day (and on a manual
 *    sync) the archived listing of every kind is read and those documents removed; the listing resumes
 *    across runs. Merged records are removed via the merge webhook.
 *  - Webhook hints re-read the named records with batch read; ids HubSpot no longer returns are deleted.
 *
 * Access: see hubspot-render.ts (owner + owner's teams → restricted; no owner → source). When an
 * owner's teams or a team's members change, every document of that owner/team gets the new list.
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { hubspotClientForSource, hubspotGrantedScopes, HubSpotApiError, HUBSPOT_PROVIDER, type HubSpotClient, type HubSpotDeps } from "./hubspot-client";
import {
  ASSOCIATIONS,
  HUBSPOT_KINDS,
  KIND_INFO,
  NAME_PROPERTIES,
  hubspotAccess,
  hubspotExternalId,
  recordName,
  renderCompany,
  renderContact,
  renderDeal,
  renderEngagement,
  renderTicket,
  teamMembers,
  toDate,
  type HubSpotEngagementKind,
  type HubSpotKind,
  type HubSpotOwner,
  type HubSpotRecord,
  type HubSpotRecordKind,
  type RelatedNote,
  type RelatedRecord,
  type Rendered,
  type RenderContext,
} from "./hubspot-render";
import { readHubSpotHint } from "./hubspot-webhooks";

const DEFAULT_BUDGET_MS = 200_000;
const ARCHIVED_EVERY_MS = 24 * 3600_000;
/** Re-read this far before `since` at the start of a run (search indexing lag). */
const SEARCH_LOOKBACK_MS = 5 * 60_000;
const SEARCH_PAGE = 100;
/** The search API refuses `after` beyond 10,000. */
const SEARCH_WINDOW = 10_000;
const BATCH = 100;
const NOTES_PER_RECORD = 50;

// ── State ────────────────────────────────────────────────────────────────────

interface PassCursor {
  /** Epoch ms (string) of the newest last-modified value fully processed. */
  since?: string;
  /** Offset within records sharing `since` (only while a page made no progress). */
  after?: string;
}

export interface HubSpotCursor {
  version: 1;
  passes: Partial<Record<HubSpotKind, PassCursor>>;
  /** Daily archived listing: when it last finished, and where a listing in progress stopped. */
  archived?: { checkedAt?: string; kind?: HubSpotKind; after?: string | null };
  /** Access fingerprint per owner id and per team id. */
  ownerAcl?: Record<string, string>;
  teamAcl?: Record<string, string>;
  /** Kinds HubSpot refused for missing scopes on the last run. */
  skipped?: HubSpotKind[];
}

export function readHubSpotCursor(value: unknown): HubSpotCursor {
  const v = value as Partial<HubSpotCursor> | null;
  if (v && v.version === 1 && v.passes) return { ...v, passes: { ...v.passes } } as HubSpotCursor;
  return { version: 1, passes: {} };
}

export interface HubSpotSyncDeps extends HubSpotDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

class OutOfTime extends Error {}

// ── Identity ─────────────────────────────────────────────────────────────────

export async function recordHubSpotIdentity(userId: string, hubspotUserId: string | number | null | undefined, email?: string | null): Promise<void> {
  if (hubspotUserId === null || hubspotUserId === undefined || hubspotUserId === "") return;
  const externalId = String(hubspotUserId);
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider: HUBSPOT_PROVIDER, externalId } },
    create: { userId, provider: HUBSPOT_PROVIDER, externalId, email: email?.toLowerCase() ?? null },
    update: { userId, ...(email ? { email: email.toLowerCase() } : {}) },
  });
}

// ── API helpers ──────────────────────────────────────────────────────────────

interface Paged<T> {
  results: T[];
  paging?: { next?: { after?: string } };
}

async function listAll<T>(client: HubSpotClient, path: (after: string | null) => string): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const page: Paged<T> = await client.request<Paged<T>>("GET", path(after));
    out.push(...(page.results ?? []));
    after = page.paging?.next?.after ?? null;
    if (!after) break;
  }
  return out;
}

export async function loadOwners(client: HubSpotClient): Promise<Map<string, HubSpotOwner>> {
  const owners = new Map<string, HubSpotOwner>();
  for (const archived of [false, true]) {
    const list = await listAll<HubSpotOwner>(client, after => `/crm/v3/owners?limit=500&archived=${archived}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    for (const o of list) if (!owners.has(String(o.id))) owners.set(String(o.id), { ...o, id: String(o.id), archived });
  }
  return owners;
}

interface Pipeline {
  id: string;
  label: string;
  stages?: Array<{ id: string; label: string; metadata?: { probability?: string | number | null } }>;
}

async function loadPipelines(client: HubSpotClient, object: "deals" | "tickets", ctx: RenderContext): Promise<void> {
  const res = await client.request<{ results: Pipeline[] }>("GET", `/crm/v3/pipelines/${object}`);
  for (const p of res.results ?? []) {
    ctx.pipelines.set(`${object}:${p.id}`, p.label);
    for (const s of p.stages ?? []) {
      const prob = s.metadata?.probability;
      const stage = { label: s.label, pipelineLabel: p.label, probability: prob === undefined || prob === null || prob === "" ? null : Number(prob) };
      ctx.stages.set(`${object}:${p.id}:${s.id}`, stage);
      if (!ctx.stages.has(`${object}::${s.id}`)) ctx.stages.set(`${object}::${s.id}`, stage);
    }
  }
}

const isScopeError = (err: unknown) => err instanceof HubSpotApiError && (err.status === 403 || err.category === "MISSING_SCOPES");

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Associated ids per record id, from the v4 batch associations API. */
async function associationsOf(client: HubSpotClient, from: HubSpotKind, to: HubSpotKind, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const part of chunks(ids, 1000)) {
    const res = await client.request<{ results?: Array<{ from: { id: string | number }; to?: Array<{ toObjectId: string | number }> }> }>(
      "POST",
      `/crm/v4/associations/${from}/${to}/batch/read`,
      { inputs: part.map(id => ({ id })) }
    );
    for (const r of res.results ?? []) out.set(String(r.from.id), (r.to ?? []).map(t => String(t.toObjectId)));
  }
  return out;
}

async function batchRead(client: HubSpotClient, kind: HubSpotKind, ids: string[], properties: string[]): Promise<HubSpotRecord[]> {
  const out: HubSpotRecord[] = [];
  for (const part of chunks([...new Set(ids)], BATCH)) {
    const res = await client.request<{ results?: HubSpotRecord[] }>("POST", `/crm/v3/objects/${kind}/batch/read`, {
      properties,
      inputs: part.map(id => ({ id })),
    });
    out.push(...(res.results ?? []).map(r => ({ ...r, id: String(r.id) })));
  }
  return out;
}

function fingerprint(a: DocumentAccessInput): string {
  const ids = (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();
  return createHash("sha256").update(`${a.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncHubspot(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runHubSpotSync(sourceId, ctx);
}

interface Existing {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  metadata: unknown;
}

interface DocMeta {
  hubspotOwnerId?: string | null;
  hubspotTeamId?: string | null;
}

export async function runHubSpotSync(sourceId: string, ctx: ConnectorSyncContext, deps: HubSpotSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const config = (source.config ?? {}) as Record<string, unknown>;
  const portalId = config.hubspotPortalId ? String(config.hubspotPortalId) : null;
  if (!portalId) throw new Error("This HubSpot source is missing its portal id. Reconnect HubSpot from Sources.");
  const accessMode = config.accessMode === "source" ? "source" : "owner_team";

  const client = await hubspotClientForSource(source.id, deps);
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const checkTime = () => {
    if (Date.now() > deadline) throw new OutOfTime();
  };
  const cursor = readHubSpotCursor(source.syncCursor);
  const hint = readHubSpotHint(ctx.hint);
  const { runId } = ctx;
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  // Kinds this connection may read: skip ones whose optional scope was not granted.
  const granted = hubspotGrantedScopes(config);
  const skipped = new Set<HubSpotKind>();
  const kinds = HUBSPOT_KINDS.filter(k => {
    const scope = KIND_INFO[k].scope;
    const ok = !scope || granted.length === 0 || granted.includes(scope);
    if (!ok) skipped.add(k);
    return ok;
  });

  // ── Owners, teams, pipelines ──
  const owners = await loadOwners(client);
  const members = teamMembers(owners.values());
  const render: RenderContext = { portalId, owners, stages: new Map(), pipelines: new Map() };
  await loadPipelines(client, "deals", render);
  if (kinds.includes("tickets")) {
    try {
      await loadPipelines(client, "tickets", render);
    } catch (err) {
      if (!isScopeError(err)) throw err;
      kinds.splice(kinds.indexOf("tickets"), 1);
      skipped.add("tickets");
    }
  }
  const accessOf = (ownerId: string | null | undefined, teamId: string | null | undefined) =>
    hubspotAccess(ownerId || null, teamId || null, owners, members, accessMode);

  const existing = new Map<string, Existing>(
    (
      await prisma.document.findMany({
        where: { sourceId: source.id },
        select: { id: true, externalId: true, sourceUpdatedAt: true, indexStatus: true, metadata: true },
      })
    ).map(d => [d.externalId, d])
  );
  const fresh = (externalId: string, modified: Date | null) => {
    const d = existing.get(externalId);
    return Boolean(d && modified && d.indexStatus === "indexed" && d.sourceUpdatedAt?.getTime() === modified.getTime());
  };
  const remove = async (externalIds: string[]) => {
    const present = [...new Set(externalIds)].filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };

  // ── Ownership/team changes: re-apply access to the documents concerned ──
  cursor.ownerAcl ??= {};
  cursor.teamAcl ??= {};
  const changedOwners = new Set<string>();
  const changedTeams = new Set<string>();
  for (const o of owners.values()) {
    const key = fingerprint(accessOf(o.id, null));
    if (cursor.ownerAcl[o.id] && cursor.ownerAcl[o.id] !== key) changedOwners.add(o.id);
    cursor.ownerAcl[o.id] = key;
  }
  for (const [teamId] of members) {
    const key = fingerprint(accessOf(null, teamId));
    if (cursor.teamAcl[teamId] && cursor.teamAcl[teamId] !== key) changedTeams.add(teamId);
    cursor.teamAcl[teamId] = key;
  }
  if (changedOwners.size || changedTeams.size) {
    for (const doc of existing.values()) {
      const m = (doc.metadata ?? {}) as DocMeta;
      if ((m.hubspotOwnerId && changedOwners.has(m.hubspotOwnerId)) || (m.hubspotTeamId && changedTeams.has(m.hubspotTeamId))) {
        await applyDocumentAccess(prisma, doc.id, accessOf(m.hubspotOwnerId, m.hubspotTeamId));
      }
    }
  }
  await saveCursor();

  // ── Related records (names cached for the run) ──
  const names = new Map<string, string>();
  const nameOf = async (kind: HubSpotRecordKind, ids: string[]): Promise<RelatedRecord[]> => {
    const missing = ids.filter(id => !names.has(`${kind}:${id}`));
    if (missing.length) {
      const found = await batchRead(client, kind, missing, NAME_PROPERTIES[kind]);
      for (const r of found) names.set(`${kind}:${r.id}`, recordName(kind, r.properties, r.id));
      // Records we can't read (deleted, or no scope) are left out rather than retried in this run.
      for (const id of missing) if (!names.has(`${kind}:${id}`)) names.set(`${kind}:${id}`, "");
    }
    return ids.map(id => ({ kind, id, name: names.get(`${kind}:${id}`) ?? "" })).filter(r => r.name);
  };

  /** Write the documents for one page/batch of records of `kind`. */
  const processRecords = async (kind: HubSpotKind, records: HubSpotRecord[], force: boolean) => {
    const info = KIND_INFO[kind];
    const todo = records.filter(r => force || !fresh(hubspotExternalId(kind, r.id), toDate(r.properties[info.modified]) ?? toDate(r.updatedAt)));
    if (todo.length === 0) return;
    const ids = todo.map(r => r.id);

    const assoc = new Map<HubSpotKind, Map<string, string[]>>();
    for (const to of ASSOCIATIONS[kind]) {
      if (!kinds.includes(to)) continue;
      try {
        assoc.set(to, await associationsOf(client, kind, to, ids));
      } catch (err) {
        if (!isScopeError(err)) throw err;
      }
    }
    // Related records' names, fetched once for the whole page.
    for (const to of ASSOCIATIONS[kind]) {
      if (to === "notes") continue;
      const all = [...(assoc.get(to)?.values() ?? [])].flatMap(list => list.slice(0, 50));
      if (all.length) {
        try {
          await nameOf(to, [...new Set(all)]);
        } catch (err) {
          if (!isScopeError(err)) throw err;
        }
      }
    }
    // Notes shown on deals and tickets.
    const noteBodies = new Map<string, RelatedNote>();
    const noteIds = [...(assoc.get("notes")?.values() ?? [])].flatMap(list => list.slice(-NOTES_PER_RECORD));
    if (noteIds.length) {
      for (const n of await batchRead(client, "notes", noteIds, ["hs_note_body", "hs_timestamp", "hubspot_owner_id"])) {
        noteBodies.set(n.id, { id: n.id, timestamp: n.properties.hs_timestamp, ownerId: n.properties.hubspot_owner_id, body: n.properties.hs_note_body ?? "" });
      }
    }

    for (const r of todo) {
      checkTime();
      const related: RelatedRecord[] = [];
      for (const to of ASSOCIATIONS[kind]) {
        if (to === "notes") continue;
        const list = assoc.get(to)?.get(r.id) ?? [];
        related.push(...list.slice(0, 50).map(id => ({ kind: to, id, name: names.get(`${to}:${id}`) ?? "" })).filter(x => x.name));
      }
      const notes = (assoc.get("notes")?.get(r.id) ?? []).map(id => noteBodies.get(id)).filter((n): n is RelatedNote => Boolean(n));
      let doc: Rendered;
      switch (kind) {
        case "companies":
          doc = renderCompany(r, related, render);
          break;
        case "contacts":
          doc = renderContact(r, related, render);
          break;
        case "deals":
          doc = renderDeal(r, related, notes, render);
          break;
        case "tickets":
          doc = renderTicket(r, related, notes, render);
          break;
        default:
          doc = renderEngagement(kind as HubSpotEngagementKind, r, related, render);
      }
      const ownerId = r.properties.hubspot_owner_id || null;
      const teamId = r.properties.hubspot_team_id || null;
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: hubspotExternalId(kind, r.id),
        title: doc.title.slice(0, 500),
        url: doc.url,
        fileType: info.fileType,
        content: doc.content,
        sourceUpdatedAt: toDate(r.properties[info.modified]) ?? toDate(r.updatedAt),
        access: accessOf(ownerId, teamId),
        metadata: {
          ...scopeMetadata("hubspot", []),
          hubspotKind: kind,
          hubspotId: r.id,
          hubspotOwnerId: ownerId,
          hubspotTeamId: teamId,
          related: related.slice(0, 20).map(x => ({ kind: x.kind, id: x.id })),
        },
      });
    }
  };

  const runPass = async (kind: HubSpotKind) => {
    const info = KIND_INFO[kind];
    const state = (cursor.passes[kind] ??= {});
    if (state.since && !state.after) state.since = String(Math.max(0, Number(state.since) - SEARCH_LOOKBACK_MS));
    for (;;) {
      checkTime();
      const body: Record<string, unknown> = {
        filterGroups: state.since ? [{ filters: [{ propertyName: info.modified, operator: "GTE", value: state.since }] }] : [],
        sorts: [{ propertyName: info.modified, direction: "ASCENDING" }],
        properties: info.properties,
        limit: SEARCH_PAGE,
        ...(state.after ? { after: state.after } : {}),
      };
      const page = await client.request<Paged<HubSpotRecord>>("POST", `/crm/v3/objects/${kind}/search`, body);
      const results = (page.results ?? []).map(r => ({ ...r, id: String(r.id) }));
      await processRecords(kind, results, false);

      const last = results.at(-1);
      const lastMod = last ? toDate(last.properties[info.modified]) ?? toDate(last.updatedAt) : null;
      const next = page.paging?.next?.after ?? null;
      const lastMs = lastMod ? String(lastMod.getTime()) : null;
      if (!next) {
        if (lastMs) state.since = lastMs;
        delete state.after;
        await saveCursor();
        break;
      }
      if (lastMs && lastMs !== state.since) {
        // Progress: restart the window at the newest timestamp seen (re-reads at the boundary are skipped as fresh).
        state.since = lastMs;
        delete state.after;
      } else if (Number(next) + SEARCH_PAGE <= SEARCH_WINDOW) {
        state.after = next;
      } else {
        // More than 10,000 records share one timestamp: the search API cannot page further.
        console.warn(`[HubSpot] ${kind}: over ${SEARCH_WINDOW} records share one modified time; skipping past it`);
        state.since = String(Number(lastMs ?? state.since ?? 0) + 1);
        delete state.after;
      }
      await saveCursor();
    }
  };

  const archivedPass = async () => {
    const state = (cursor.archived ??= {});
    const order = kinds;
    let index = state.kind ? Math.max(0, order.indexOf(state.kind)) : 0;
    for (; index < order.length; index++) {
      const kind = order[index];
      if (state.kind !== kind) {
        state.kind = kind;
        state.after = null;
      }
      for (;;) {
        checkTime();
        const page = await client.request<Paged<{ id: string | number }>>(
          "GET",
          `/crm/v3/objects/${kind}?archived=true&limit=100&properties=hs_object_id${state.after ? `&after=${encodeURIComponent(state.after)}` : ""}`
        );
        await remove((page.results ?? []).map(r => hubspotExternalId(kind, String(r.id))));
        state.after = page.paging?.next?.after ?? null;
        await saveCursor();
        if (!state.after) break;
      }
    }
    cursor.archived = { checkedAt: new Date().toISOString() };
    await saveCursor();
  };

  let paused = false;
  try {
    // Records named by webhooks first, re-read even if they look current; ids HubSpot no longer has are deleted.
    for (const kind of HUBSPOT_KINDS) {
      const ids = [...new Set(hint?.objects[kind] ?? [])].filter(id => /^\d+$/.test(id));
      if (ids.length === 0 || !kinds.includes(kind)) continue;
      checkTime();
      const found = await batchRead(client, kind, ids, KIND_INFO[kind].properties);
      const foundIds = new Set(found.map(r => r.id));
      await remove(ids.filter(id => !foundIds.has(id)).map(id => hubspotExternalId(kind, id)));
      await processRecords(kind, found, true);
    }

    for (const kind of kinds) {
      try {
        await runPass(kind);
      } catch (err) {
        if (!isScopeError(err)) throw err;
        skipped.add(kind);
        console.warn(`[HubSpot] Skipping ${kind}: the connection lacks the scope to read them`);
      }
    }

    if (!cursor.archived) {
      // First sync: search never returns archived records, so there is nothing to remove yet.
      cursor.archived = { checkedAt: new Date().toISOString() };
    } else {
      const inProgress = cursor.archived.kind !== undefined;
      const stale = !cursor.archived.checkedAt || Date.now() - Date.parse(cursor.archived.checkedAt) > ARCHIVED_EVERY_MS;
      if (ctx.trigger !== "webhook" && (ctx.trigger === "manual" || inProgress || stale)) await archivedPass();
    }
  } catch (err) {
    if (!(err instanceof OutOfTime)) {
      await saveCursor().catch(() => undefined);
      throw err;
    }
    paused = true;
  }
  cursor.skipped = [...skipped];
  await saveCursor();

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[HubSpot] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing HubSpot: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleCrmContinuation } = await import("@/lib/jobs/register/crm");
  await scheduleCrmContinuation(source);
}

/**
 * Salesforce connector (CON-19, with CON-02/06/13).
 *
 * Indexes Accounts, Contacts, Opportunities, Cases, Leads, Tasks and Events (activity), Notes and
 * ContentNotes, and published Knowledge articles when Knowledge is enabled — each as one readable
 * document. Rendering and the sharing approximation live in salesforce-render.ts; OAuth, refresh and
 * the instance URL in salesforce-client.ts.
 *
 * Sync model (Source.syncCursor, see SalesforceCursor):
 *  - Fields come from each object's describe, so orgs without an optional field (CurrencyIsoCode,
 *    Knowledge) or where field-level security hides one still sync.
 *  - Per object: `SELECT … WHERE SystemModstamp >= :since ORDER BY SystemModstamp, Id`, following
 *    nextRecordsUrl (queryMore). `since` moves to the last record's SystemModstamp after every batch,
 *    so a run that hits its time budget resumes there (records at the boundary are re-read and skipped
 *    because their stored document already has that timestamp). First run = full backfill.
 *  - Deletions: `getDeleted` (sobjects/<Object>/deleted) since the last check, for every replicateable
 *    object. If the last check is older than Salesforce keeps deletions (~30 days), or the object is not
 *    replicateable (ContentNote, Knowledge), a reconcile lists every id and removes the rest.
 *  - No Salesforce push: sources poll every 30 minutes (lib/jobs/register/crm.ts).
 *  - When the org-wide defaults change, every document's access is recomputed from its stored metadata.
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess } from "@/modules/sources/pipeline";
import {
  salesforceClientForSource,
  salesforceUserKey,
  SalesforceApiError,
  SALESFORCE_PROVIDER,
  type QueryResult,
  type SalesforceClient,
  type SalesforceDeps,
  type SalesforceSourceConfig,
} from "./salesforce-client";
import {
  FILE_TYPE,
  OBJECT_FIELDS,
  SALESFORCE_OBJECTS,
  SHARING_OBJECTS,
  field,
  renderSalesforceRecord,
  salesforceAccess,
  salesforceExternalId,
  sfDate,
  type ContentLink,
  type SalesforceObject,
  type SfRecord,
  type SharingModels,
} from "./salesforce-render";

const DEFAULT_BUDGET_MS = 200_000;
const BATCH_SIZE = 500;
/** Salesforce keeps deleted-record ids for about 30 days; stay inside that. */
const DELETED_WINDOW_MS = 29 * 24 * 3600_000;
/** getDeleted needs a range of at least a minute. */
const DELETED_MIN_RANGE_MS = 2 * 60_000;
const RECONCILE_EVERY_MS = 24 * 3600_000;
const MAX_KNOWLEDGE_BODY_FIELDS = 10;

// ── State ────────────────────────────────────────────────────────────────────

export interface SalesforceCursor {
  version: 1;
  /** Per object: the newest SystemModstamp (ISO) fully processed. */
  passes: Partial<Record<SalesforceObject, { since?: string }>>;
  /** Per object: end of the last getDeleted window (ISO). */
  deleted?: Partial<Record<SalesforceObject, string>>;
  /** Per object: last full id reconcile (ISO). */
  reconciledAt?: Partial<Record<SalesforceObject, string>>;
  /** Fingerprint of the org-wide defaults last applied. */
  sharingFp?: string;
  /** Objects this org or user cannot query. */
  unavailable?: SalesforceObject[];
}

export function readSalesforceCursor(value: unknown): SalesforceCursor {
  const v = value as Partial<SalesforceCursor> | null;
  if (v && v.version === 1 && v.passes) return { ...v, passes: { ...v.passes } } as SalesforceCursor;
  return { version: 1, passes: {} };
}

export interface SalesforceSyncDeps extends SalesforceDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
  /** Clock for the deletion windows (tests). */
  clock?: () => Date;
}

class OutOfTime extends Error {}

// ── Identity ─────────────────────────────────────────────────────────────────

export async function recordSalesforceIdentity(userId: string, orgId: string, salesforceUserId: string, email?: string | null): Promise<void> {
  if (!orgId || !salesforceUserId) return;
  const externalId = salesforceUserKey(orgId, salesforceUserId);
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider: SALESFORCE_PROVIDER, externalId } },
    create: { userId, provider: SALESFORCE_PROVIDER, externalId, email: email?.toLowerCase() ?? null },
    update: { userId, ...(email ? { email: email.toLowerCase() } : {}) },
  });
}

// ── SOQL helpers ─────────────────────────────────────────────────────────────

/** SOQL datetime literal (no quotes), floored to the second. */
export function soqlDateTime(iso: string): string {
  return new Date(iso).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const soqlString = (v: string) => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

interface DescribeField {
  name: string;
  type?: string;
  relationshipName?: string | null;
  custom?: boolean;
  extraTypeInfo?: string | null;
}
interface Describe {
  name: string;
  replicateable?: boolean;
  queryable?: boolean;
  fields: DescribeField[];
}

export interface ObjectPlan {
  object: SalesforceObject;
  fields: string[];
  modstamp: string;
  replicateable: boolean;
  /** Knowledge: rich text fields holding the article body. */
  bodyFields: string[];
}

/** Keep the wanted fields the org's describe has (relationship paths need their relationship). */
export function planObject(object: SalesforceObject, describe: Describe): ObjectPlan | null {
  const names = new Set(describe.fields.map(f => f.name));
  const relations = new Set(describe.fields.map(f => f.relationshipName).filter((r): r is string => Boolean(r)));
  const modstamp = names.has("SystemModstamp") ? "SystemModstamp" : names.has("LastModifiedDate") ? "LastModifiedDate" : null;
  if (!modstamp || !names.has("Id")) return null;
  const fields = OBJECT_FIELDS[object].filter(f => (f.includes(".") ? relations.has(f.split(".")[0]) : names.has(f)));
  const bodyFields =
    object === "Knowledge__kav"
      ? describe.fields
          .filter(f => f.custom && (f.extraTypeInfo === "richtextarea" || f.type === "textarea"))
          .map(f => f.name)
          .slice(0, MAX_KNOWLEDGE_BODY_FIELDS)
      : [];
  return { object, fields: [...new Set([...fields, ...bodyFields, modstamp])], modstamp, replicateable: describe.replicateable === true, bodyFields };
}

export function buildQuery(plan: ObjectPlan, since: string | undefined): string {
  const where: string[] = [];
  if (plan.object === "Knowledge__kav") where.push("PublishStatus = 'Online'", "IsLatestVersion = true");
  if (since) where.push(`${plan.modstamp} >= ${soqlDateTime(since)}`);
  return `SELECT ${plan.fields.join(", ")} FROM ${plan.object}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${plan.modstamp} ASC, Id ASC`;
}

const LEGACY_ACCESS: Record<string, string> = { None: "Private", Read: "Read", Edit: "ReadWrite", ReadEditTransfer: "ReadWriteTransfer", All: "FullAccess", ControlledByParent: "ControlledByParent" };

/** Org-wide defaults: EntityDefinition first, then the Organization's Default*Access fields. Unknown → Private. */
export async function loadSharingModels(client: SalesforceClient): Promise<SharingModels> {
  try {
    const res = await client.query<{ QualifiedApiName: string; InternalSharingModel: string | null }>(
      `SELECT QualifiedApiName, InternalSharingModel FROM EntityDefinition WHERE QualifiedApiName IN (${SHARING_OBJECTS.map(soqlString).join(", ")})`
    );
    const models: SharingModels = {};
    for (const r of res.records) if (r.InternalSharingModel) models[r.QualifiedApiName] = r.InternalSharingModel;
    if (Object.keys(models).length) return models;
  } catch (err) {
    if (!(err instanceof SalesforceApiError) || err.status === 401) throw err;
  }
  try {
    const res = await client.query<Record<string, string | null>>(
      "SELECT DefaultAccountAccess, DefaultContactAccess, DefaultOpportunityAccess, DefaultLeadAccess, DefaultCaseAccess, DefaultCalendarAccess FROM Organization"
    );
    const org = res.records[0] ?? {};
    const map = (v: string | null | undefined) => (v ? LEGACY_ACCESS[v] ?? v : undefined);
    return {
      Account: map(org.DefaultAccountAccess),
      Contact: map(org.DefaultContactAccess),
      Opportunity: map(org.DefaultOpportunityAccess),
      Lead: map(org.DefaultLeadAccess),
      Case: map(org.DefaultCaseAccess),
      Event: map(org.DefaultCalendarAccess) === "Private" ? "Private" : undefined,
    };
  } catch (err) {
    if (!(err instanceof SalesforceApiError) || err.status === 401) throw err;
    return {};
  }
}

/** The subset of a record its access depends on, stored in metadata so access can be recomputed. */
function aclSnapshot(r: SfRecord): SfRecord {
  const out: SfRecord = {};
  const put = (path: string) => {
    const v = field(r, path);
    if (v === null) return;
    const parts = path.split(".");
    let cur = out;
    for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as SfRecord;
    cur[parts[parts.length - 1]] = v;
  };
  ["OwnerId", "Owner.Email", "AccountId", "Account.OwnerId", "Account.Owner.Email", "IsPrivate", "What.Type", "Who.Type", "Parent.Type"].forEach(put);
  return out;
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncSalesforce(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runSalesforceSync(sourceId, ctx);
}

interface Existing {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  metadata: unknown;
}

interface DocMeta {
  sfObject?: SalesforceObject;
  sfAcl?: SfRecord;
  sfLinks?: ContentLink[];
}

export async function runSalesforceSync(sourceId: string, ctx: ConnectorSyncContext, deps: SalesforceSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const config = (source.config ?? {}) as SalesforceSourceConfig;
  const orgId = config.salesforceOrgId;
  if (!orgId) throw new Error("This Salesforce source is missing its org id. Reconnect Salesforce from Sources.");

  const client = await salesforceClientForSource(source.id, deps);
  const clock = deps.clock ?? (() => new Date());
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const checkTime = () => {
    if (Date.now() > deadline) throw new OutOfTime();
  };
  const cursor = readSalesforceCursor(source.syncCursor);
  const { runId } = ctx;
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };
  const runStartedAt = clock();

  // ── Which objects this org/user can query, and their fields ──
  const global = await client.request<{ sobjects: Array<{ name: string; queryable?: boolean }> }>("GET", `${client.base}/sobjects`);
  const queryable = new Set((global.sobjects ?? []).filter(o => o.queryable !== false).map(o => o.name));
  const plans: ObjectPlan[] = [];
  const unavailable: SalesforceObject[] = [];
  for (const object of SALESFORCE_OBJECTS) {
    if (!queryable.has(object)) {
      unavailable.push(object);
      continue;
    }
    try {
      const describe = await client.request<Describe>("GET", `${client.base}/sobjects/${object}/describe`);
      const plan = planObject(object, describe);
      if (plan) plans.push(plan);
      else unavailable.push(object);
    } catch (err) {
      if (!(err instanceof SalesforceApiError) || err.status === 401 || err.errorCode === "REQUEST_LIMIT_EXCEEDED") throw err;
      unavailable.push(object);
    }
  }
  cursor.unavailable = unavailable;

  const models = await loadSharingModels(client);
  const instanceUrl = client.instanceUrl();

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

  // ── Org-wide defaults changed: recompute every document's access ──
  const sharingFp = createHash("sha256").update(JSON.stringify(Object.entries(models).sort())).digest("hex").slice(0, 32);
  if (cursor.sharingFp && cursor.sharingFp !== sharingFp) {
    for (const doc of existing.values()) {
      const m = (doc.metadata ?? {}) as DocMeta;
      if (!m.sfObject) continue;
      await applyDocumentAccess(prisma, doc.id, salesforceAccess(m.sfObject, m.sfAcl ?? {}, orgId, models, m.sfLinks ?? []));
    }
  }
  cursor.sharingFp = sharingFp;
  await saveCursor();

  /** ContentNote links (ContentDocumentLink) per note id. */
  const linksFor = async (ids: string[]): Promise<Map<string, ContentLink[]>> => {
    const out = new Map<string, ContentLink[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      let res: QueryResult<SfRecord> = await client.query<SfRecord>(
        `SELECT ContentDocumentId, LinkedEntityId, LinkedEntity.Type, LinkedEntity.Name FROM ContentDocumentLink WHERE ContentDocumentId IN (${part.map(soqlString).join(", ")})`
      );
      for (;;) {
        for (const l of res.records) {
          const docId = field(l, "ContentDocumentId");
          const entity = field(l, "LinkedEntityId");
          if (!docId || !entity) continue;
          const list = out.get(docId) ?? [];
          list.push({ linkedEntityId: entity, type: field(l, "LinkedEntity.Type"), name: field(l, "LinkedEntity.Name") });
          out.set(docId, list);
        }
        if (res.done || !res.nextRecordsUrl) break;
        res = await client.queryMore<SfRecord>(res.nextRecordsUrl);
      }
    }
    return out;
  };

  const processRecords = async (plan: ObjectPlan, records: SfRecord[]) => {
    const keyOf = (r: SfRecord) => (plan.object === "Knowledge__kav" ? field(r, "KnowledgeArticleId") ?? field(r, "Id") : field(r, "Id"));
    const todo = records.filter(r => {
      const id = keyOf(r);
      return id && !fresh(salesforceExternalId(plan.object, id), sfDate(field(r, plan.modstamp)));
    });
    if (todo.length === 0) return;
    const links = plan.object === "ContentNote" ? await linksFor(todo.map(r => field(r, "Id")!)) : new Map<string, ContentLink[]>();

    for (const r of todo) {
      checkTime();
      const id = keyOf(r)!;
      const recordLinks = links.get(field(r, "Id") ?? "") ?? [];
      let body: string | undefined;
      if (plan.object === "ContentNote") {
        body = await client.text(`${client.base}/sobjects/ContentNote/${encodeURIComponent(field(r, "Id")!)}/Content`).catch(err => {
          if (err instanceof SalesforceApiError && err.status !== 401 && err.errorCode !== "REQUEST_LIMIT_EXCEEDED") return undefined;
          throw err;
        });
      } else if (plan.bodyFields.length) {
        body = plan.bodyFields.map(f => field(r, f)).filter(Boolean).join("\n\n");
      }
      const doc = renderSalesforceRecord(plan.object, r, instanceUrl, { body, links: recordLinks });
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: salesforceExternalId(plan.object, id),
        title: doc.title.slice(0, 500),
        url: doc.url,
        fileType: FILE_TYPE[plan.object],
        content: doc.content,
        sourceUpdatedAt: sfDate(field(r, plan.modstamp)),
        access: salesforceAccess(plan.object, r, orgId, models, recordLinks),
        metadata: {
          ...scopeMetadata("salesforce", []),
          sfObject: plan.object,
          sfId: field(r, "Id"),
          sfAcl: aclSnapshot(r),
          ...(plan.object === "ContentNote" ? { sfLinks: recordLinks.slice(0, 50) } : {}),
          accountId: field(r, "AccountId"),
        },
      });
    }
  };

  const runPass = async (plan: ObjectPlan) => {
    const state = (cursor.passes[plan.object] ??= {});
    // The first full listing covers deletions up to now; getDeleted takes over from here.
    cursor.deleted ??= {};
    if (!state.since && !cursor.deleted[plan.object]) cursor.deleted[plan.object] = runStartedAt.toISOString();
    checkTime();
    let res = await client.query<SfRecord>(buildQuery(plan, state.since), BATCH_SIZE);
    for (;;) {
      await processRecords(plan, res.records);
      const last = res.records.at(-1);
      const lastMod = last ? sfDate(field(last, plan.modstamp)) : null;
      if (lastMod) state.since = lastMod.toISOString();
      await saveCursor();
      if (res.done || !res.nextRecordsUrl) break;
      checkTime();
      res = await client.queryMore<SfRecord>(res.nextRecordsUrl, BATCH_SIZE);
    }
  };

  /** Every live id of an object (for reconciles). */
  const liveIds = async (plan: ObjectPlan): Promise<Set<string>> => {
    const key = plan.object === "Knowledge__kav" ? "KnowledgeArticleId" : "Id";
    const where = plan.object === "Knowledge__kav" ? " WHERE PublishStatus = 'Online' AND IsLatestVersion = true" : "";
    const ids = new Set<string>();
    let res = await client.query<SfRecord>(`SELECT ${key} FROM ${plan.object}${where}`, 2000);
    for (;;) {
      for (const r of res.records) {
        const v = field(r, key);
        if (v) ids.add(v);
      }
      if (res.done || !res.nextRecordsUrl) break;
      checkTime();
      res = await client.queryMore<SfRecord>(res.nextRecordsUrl, 2000);
    }
    return ids;
  };

  const reconcile = async (plan: ObjectPlan) => {
    const live = await liveIds(plan);
    const prefix = salesforceExternalId(plan.object, "");
    await remove([...existing.keys()].filter(id => id.startsWith(prefix) && !live.has(id.slice(prefix.length))));
    cursor.reconciledAt ??= {};
    cursor.reconciledAt[plan.object] = clock().toISOString();
    await saveCursor();
  };

  const deletions = async (plan: ObjectPlan) => {
    const now = clock();
    cursor.deleted ??= {};
    const last = cursor.deleted[plan.object];
    if (!plan.replicateable) {
      const at = cursor.reconciledAt?.[plan.object];
      if (ctx.trigger === "manual" || !at || now.getTime() - Date.parse(at) > RECONCILE_EVERY_MS) await reconcile(plan);
      return;
    }
    if (!last || now.getTime() - Date.parse(last) > DELETED_WINDOW_MS) {
      await reconcile(plan);
      cursor.deleted[plan.object] = now.toISOString();
      await saveCursor();
      return;
    }
    if (now.getTime() - Date.parse(last) < DELETED_MIN_RANGE_MS) return;
    checkTime();
    const res = await client.request<{ deletedRecords?: Array<{ id: string }>; latestDateCovered?: string }>(
      "GET",
      `${client.base}/sobjects/${plan.object}/deleted/?start=${encodeURIComponent(soqlDateTime(last))}&end=${encodeURIComponent(soqlDateTime(now.toISOString()))}`
    );
    await remove((res.deletedRecords ?? []).map(d => salesforceExternalId(plan.object, d.id)));
    const covered = sfDate(res.latestDateCovered ?? null);
    cursor.deleted[plan.object] = (covered && covered.getTime() <= now.getTime() ? covered : now).toISOString();
    await saveCursor();
  };

  let paused = false;
  try {
    for (const plan of plans) await runPass(plan);
    for (const plan of plans) await deletions(plan);
  } catch (err) {
    if (!(err instanceof OutOfTime)) {
      await saveCursor().catch(() => undefined);
      throw err;
    }
    paused = true;
    await saveCursor();
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[Salesforce] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Salesforce: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleCrmContinuation } = await import("@/lib/jobs/register/crm");
  await scheduleCrmContinuation(source);
}

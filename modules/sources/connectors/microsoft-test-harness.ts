/**
 * Test-only fakes for the Microsoft 365 connector tests (imported only by *.test.ts): an in-memory
 * stand-in for the Prisma calls the connectors make, and a fetch router for Graph responses.
 */
import { vi } from "vitest";

export interface FakeDoc {
  externalId: string;
  title?: string;
  url?: string | null;
  fileType?: string | null;
  rawContent?: string | null;
  sourceUpdatedAt?: Date | null;
  indexStatus?: string;
  metadata?: Record<string, unknown>;
}

type Where = Record<string, unknown>;

function matches(d: FakeDoc, where: Where): boolean {
  if (where.indexStatus && d.indexStatus !== where.indexStatus) return false;
  const ext = where.externalId as { startsWith?: string } | string | undefined;
  if (typeof ext === "string" && d.externalId !== ext) return false;
  if (ext && typeof ext === "object" && ext.startsWith && !d.externalId.startsWith(ext.startsWith)) return false;
  const meta = where.metadata as { path?: string[]; array_contains?: unknown[] } | undefined;
  if (meta?.path) {
    const value = (d.metadata ?? {})[meta.path[0]];
    if (!Array.isArray(value) || !(meta.array_contains ?? []).every(v => value.includes(v))) return false;
  }
  const or = where.OR as Where[] | undefined;
  if (or) return or.some(c => matches(d, c));
  return true;
}

export function createFakeDb() {
  const state = {
    source: null as Record<string, unknown> | null,
    docs: new Map<string, FakeDoc>(),
    identities: [] as Array<{ id: string; userId: string; provider: string; externalId: string; email: string | null }>,
    userEmail: "owner@contoso.test",
  };
  const prisma = {
    source: {
      findUnique: vi.fn(async () => (state.source ? { ...state.source } : null)),
      findFirst: vi.fn(async () => (state.source ? { ...state.source } : null)),
      findMany: vi.fn(async () => (state.source ? [{ ...state.source }] : [])),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.source!, data);
        return state.source;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }: { where: { sourceId_externalId: { externalId: string } } }) => state.docs.get(where.sourceId_externalId.externalId) ?? null),
      findMany: vi.fn(async ({ where }: { where: Where }) => [...state.docs.values()].filter(d => matches(d, where))),
    },
    externalIdentity: {
      findUnique: vi.fn(async ({ where }: { where: { provider_externalId: { provider: string; externalId: string } } }) =>
        state.identities.find(i => i.provider === where.provider_externalId.provider && i.externalId === where.provider_externalId.externalId) ?? null
      ),
      create: vi.fn(async ({ data }: { data: { userId: string; provider: string; externalId: string; email: string | null } }) => {
        const row = { id: `id-${state.identities.length + 1}`, ...data };
        state.identities.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { email: string } }) => {
        const row = state.identities.find(i => i.id === where.id)!;
        row.email = data.email;
        return row;
      }),
    },
    user: { findUnique: vi.fn(async () => ({ email: state.userEmail })) },
  };
  return { state, prisma };
}

export const fakeDb = createFakeDb();

export function resetFakeDb() {
  fakeDb.state.source = null;
  fakeDb.state.docs.clear();
  fakeDb.state.identities = [];
  fakeDb.state.userEmail = "owner@contoso.test";
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export interface RouteCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: RouteCall) => Response | Promise<Response>;

/**
 * A fetch stand-in: routes are matched in order on "<METHOD> <url without host>" (a string prefix or a
 * RegExp). Unmatched calls answer 404 so a test fails loudly. Every call is recorded.
 */
export function createFetchRouter() {
  const routes: Array<{ method: string; match: string | RegExp; handler: Handler; once: boolean; used: boolean }> = [];
  const calls: RouteCall[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    let body: unknown = init?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // form bodies stay strings
      }
    }
    const call = { method, url, headers, body };
    calls.push(call);
    const path = url.replace(/^https:\/\/graph\.microsoft\.com\/v1\.0/, "");
    for (const r of routes) {
      if (r.once && r.used) continue;
      if (r.method !== method) continue;
      const ok = typeof r.match === "string" ? path.startsWith(r.match) || url.startsWith(r.match) : r.match.test(path) || r.match.test(url);
      if (!ok) continue;
      r.used = true;
      return r.handler(call);
    }
    return json({ error: { code: "itemNotFound", message: `No fake route for ${method} ${path}` } }, 404);
  });
  return {
    fetch: fetchFn as unknown as typeof fetch,
    calls,
    on(method: string, match: string | RegExp, handler: Handler | unknown, opts: { once?: boolean } = {}) {
      const h: Handler = typeof handler === "function" ? (handler as Handler) : () => json(handler);
      routes.push({ method, match, handler: h, once: !!opts.once, used: false });
      return this;
    },
  };
}

/** A Microsoft source row with a valid access token (no refresh needed). */
export function msSource(type: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "src-ms",
    workspaceId: "ws-1",
    userId: "user-1",
    type,
    accessToken: "access-token",
    refreshToken: "refresh-token",
    tokenExpiry: new Date(Date.now() + 3600_000),
    config: { tenantId: "tenant-1", microsoftUserId: "me-oid", email: "owner@contoso.test", scopes: [] as string[] },
    syncCursor: {},
    ...overrides,
  };
}

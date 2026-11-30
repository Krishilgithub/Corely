/**
 * Test-only fakes for the Google connector tests (imported only by *.test.ts): an in-memory
 * stand-in for the few Prisma calls the connectors make, and Google API error shapes.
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
  lastSeenAt?: Date | null;
}

export function createFakeDb() {
  const state = {
    source: null as Record<string, unknown> | null,
    docs: new Map<string, FakeDoc>(),
    /** SyncRun.startedAt by run id (Drive continuation reads the first run's start). */
    runs: new Map<string, Date>(),
  };
  const prisma = {
    source: {
      findUnique: vi.fn(async () => (state.source ? { ...state.source } : null)),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(state.source!, data);
        return state.source;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }: { where: { sourceId_externalId: { externalId: string } } }) => {
        return state.docs.get(where.sourceId_externalId.externalId) ?? null;
      }),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const all = [...state.docs.values()];
        return all.filter(d => {
          if (where.indexStatus && d.indexStatus !== where.indexStatus) return false;
          const ext = where.externalId as { startsWith?: string } | undefined;
          if (ext?.startsWith && !d.externalId.startsWith(ext.startsWith)) return false;
          const or = where.OR as Array<{ externalId?: string | { startsWith: string }; lastSeenAt?: null | { lt: Date } }> | undefined;
          if (or) {
            return or.some(c => {
              if ("lastSeenAt" in c) {
                return c.lastSeenAt === null ? d.lastSeenAt == null : !!d.lastSeenAt && d.lastSeenAt < c.lastSeenAt!.lt;
              }
              if (c.externalId === undefined) return false;
              return typeof c.externalId === "string" ? d.externalId === c.externalId : d.externalId.startsWith(c.externalId.startsWith);
            });
          }
          return true;
        });
      }),
    },
    syncRun: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const startedAt = state.runs.get(where.id);
        return startedAt ? { startedAt } : null;
      }),
    },
    externalIdentity: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
  };
  return { state, prisma };
}

/** A googleapis (gaxios) error. */
export function googleError(status: number, reason?: string, message = `HTTP ${status}`) {
  return Object.assign(new Error(message), {
    status,
    response: { status, data: { error: { code: status, message, errors: reason ? [{ reason }] : [] } } },
  });
}

/** The error google-auth-library throws when a refresh token is revoked. */
export function invalidGrantError() {
  return Object.assign(new Error("invalid_grant"), {
    status: 400,
    response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
  });
}

/** One fake database shared by a test file and its vi.mock("@/lib/db") factory. */
export const fakeDb = createFakeDb();

/** Fake Google API clients, set per test. `authError` makes the token refresh fail. */
export const googleFakes: {
  drive: unknown;
  gmail: unknown;
  calendar: unknown;
  authError: unknown;
  userinfo: { id: string; email: string; name?: string };
} = { drive: null, gmail: null, calendar: null, authError: null, userinfo: { id: "g-1", email: "owner@acme.test" } };

/** Module shape for vi.mock("googleapis", () => googleapisMock()). */
export function googleapisMock() {
  class OAuth2 {
    setCredentials() {}
    on() {}
    async getAccessToken() {
      if (googleFakes.authError) throw googleFakes.authError;
      return { token: "access-token" };
    }
  }
  return {
    google: {
      auth: { OAuth2 },
      drive: () => googleFakes.drive,
      gmail: () => googleFakes.gmail,
      calendar: () => googleFakes.calendar,
      oauth2: () => ({ userinfo: { get: async () => ({ data: googleFakes.userinfo }) } }),
    },
  };
}

export function resetFakes() {
  fakeDb.state.source = null;
  fakeDb.state.docs.clear();
  fakeDb.state.runs.clear();
  googleFakes.drive = googleFakes.gmail = googleFakes.calendar = null;
  googleFakes.authError = null;
}

/** A loosely typed mock function, for fake API clients whose methods tests reshape freely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LooseFn = (...args: any[]) => any;
export const looseFn = (impl?: LooseFn) => vi.fn<LooseFn>(impl);

/**
 * Helpers for tests. Database-backed tests call `describeDb` instead of `describe`:
 * they run only when TEST_DATABASE_URL (or DATABASE_URL) points at a disposable
 * Postgres with the Prisma schema pushed, and are skipped otherwise (e.g. in CI
 * without a database service).
 */
import { describe } from "vitest";

export const hasTestDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);
export const describeDb = hasTestDb ? describe : describe.skip;

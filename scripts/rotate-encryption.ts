/**
 * Re-encrypts every stored secret with the active encryption key.
 *
 * Use it after adding a new key at the FRONT of ENCRYPTION_KEYS (and deploying),
 * or once to move legacy crypto-js values (`U2FsdGVkX1...`) to the v2 format.
 * After a successful `--apply` run, older keys (and the legacy ENCRYPTION_KEY)
 * can be removed from the environment.
 *
 * What it scans:
 *   - token columns: sources.access_token, sources.refresh_token
 *   - JSON columns that may hold encrypted strings anywhere inside them:
 *     workspaces.settings, users.preferences, sources.config, oauth_states.data
 *     (any string that looks like a Noviant ciphertext is re-encrypted in place)
 *
 * Dry run by default: it decrypts everything (proving the keys work) and reports
 * what would change. Pass --apply to write. It never prints a secret.
 *
 * Run:  npx tsx scripts/rotate-encryption.ts            (dry run)
 *       npx tsx scripts/rotate-encryption.ts --apply    (write)
 */
import { loadEnvConfig } from "@next/env";
import { Pool, type PoolClient } from "pg";
import { activeKeyId, isEncryptedValue, needsReEncryption, reEncrypt } from "../lib/crypto";

loadEnvConfig(process.cwd());

const APPLY = process.argv.includes("--apply");
const BATCH = Number(process.argv.find((a) => a.startsWith("--batch="))?.split("=")[1] ?? 500);

type Target = { table: string; column: string; kind: "text" | "json" };

const TARGETS: Target[] = [
  { table: "sources", column: "access_token", kind: "text" },
  { table: "sources", column: "refresh_token", kind: "text" },
  { table: "workspaces", column: "settings", kind: "json" },
  { table: "users", column: "preferences", kind: "json" },
  { table: "sources", column: "config", kind: "json" },
  { table: "oauth_states", column: "data", kind: "json" },
];

interface Stats {
  rows: number;
  encrypted: number;
  current: number;
  rotated: number;
  plaintext: number;
  failed: number;
  conflicts: number;
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Walks a JSON value and re-encrypts every ciphertext string inside it. */
function rotateJson(value: unknown, stats: Stats): { value: unknown; changed: boolean } {
  if (typeof value === "string") {
    if (!isEncryptedValue(value)) return { value, changed: false };
    stats.encrypted++;
    if (!needsReEncryption(value)) {
      stats.current++;
      return { value, changed: false };
    }
    try {
      const next = reEncrypt(value);
      stats.rotated++;
      return { value: next, changed: true };
    } catch {
      stats.failed++;
      return { value, changed: false };
    }
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const r = rotateJson(v, stats);
      changed ||= r.changed;
      return r.value;
    });
    return { value: out, changed };
  }
  if (value && typeof value === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = rotateJson(v, stats);
      changed ||= r.changed;
      out[k] = r.value;
    }
    return { value: out, changed };
  }
  return { value, changed: false };
}

async function columnExists(client: PoolClient, t: Target): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [t.table, t.column],
  );
  return (rowCount ?? 0) > 0;
}

async function processTarget(client: PoolClient, t: Target): Promise<Stats> {
  const stats: Stats = { rows: 0, encrypted: 0, current: 0, rotated: 0, plaintext: 0, failed: 0, conflicts: 0 };
  const table = ident(t.table);
  const col = ident(t.column);
  let lastId = "";

  for (;;) {
    const { rows } = await client.query<{ id: string; v: unknown }>(
      `SELECT id::text AS id, ${col} AS v FROM ${table}
        WHERE ${col} IS NOT NULL AND id::text > $1
        ORDER BY id::text LIMIT $2`,
      [lastId, BATCH],
    );
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    for (const row of rows) {
      stats.rows++;
      let next: unknown;
      let changed = false;

      if (t.kind === "text") {
        const value = String(row.v);
        if (!isEncryptedValue(value)) {
          stats.plaintext++;
          continue;
        }
        stats.encrypted++;
        if (!needsReEncryption(value)) {
          stats.current++;
          continue;
        }
        try {
          next = reEncrypt(value);
          changed = true;
          stats.rotated++;
        } catch {
          stats.failed++;
          console.error(`  ✗ ${t.table}.${t.column} id=${row.id}: could not decrypt (wrong or missing key)`);
          continue;
        }
      } else {
        const before = stats.failed;
        const r = rotateJson(row.v, stats);
        if (stats.failed > before) {
          console.error(`  ✗ ${t.table}.${t.column} id=${row.id}: ${stats.failed - before} value(s) could not be decrypted`);
        }
        next = r.value;
        changed = r.changed;
      }

      if (!changed || !APPLY) continue;

      // Optimistic write: only if the row still holds the value we read.
      const res =
        t.kind === "text"
          ? await client.query(`UPDATE ${table} SET ${col} = $1 WHERE id::text = $2 AND ${col} = $3`, [
              next,
              row.id,
              row.v,
            ])
          : await client.query(
              `UPDATE ${table} SET ${col} = $1::jsonb WHERE id::text = $2 AND ${col} = $3::jsonb`,
              [JSON.stringify(next), row.id, JSON.stringify(row.v)],
            );
      if (res.rowCount === 0) stats.conflicts++;
    }
  }
  return stats;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }
  // Fail fast if the keyring is misconfigured.
  const active = activeKeyId();
  console.log(`${APPLY ? "APPLY" : "DRY RUN"}: re-encrypting stored secrets with active key "${active}"\n`);

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  let failed = 0;
  try {
    for (const t of TARGETS) {
      if (!(await columnExists(client, t))) {
        console.log(`- ${t.table}.${t.column}: column not found, skipped`);
        continue;
      }
      const s = await processTarget(client, t);
      failed += s.failed;
      const verb = APPLY ? "rotated" : "would rotate";
      console.log(
        `- ${t.table}.${t.column}: ${s.rows} rows, ${s.encrypted} encrypted values, ${s.current} already current, ` +
          `${verb} ${s.rotated}` +
          (s.plaintext ? `, ${s.plaintext} NOT encrypted` : "") +
          (s.failed ? `, ${s.failed} FAILED to decrypt` : "") +
          (s.conflicts ? `, ${s.conflicts} changed concurrently (re-run)` : ""),
      );
    }
  } finally {
    client.release();
    await pool.end();
  }

  if (failed) {
    console.error(`\n${failed} value(s) could not be decrypted. Keep the old keys until this is fixed.`);
    process.exit(1);
  }
  console.log(APPLY ? "\nDone." : "\nDry run only. Re-run with --apply to write.");
}

main().catch((err) => {
  console.error("rotate-encryption failed:", err instanceof Error ? err.message : "unknown error");
  process.exit(1);
});

#!/usr/bin/env bash
# Bring the database at $DATABASE_URL up to date with prisma/schema.prisma, then apply prisma/sql/*.sql.
#
# Why not `prisma db push`: indexes and functions that Prisma can't express (HNSW vector index,
# full-text/trigram GIN indexes, partial indexes, RLS) live in prisma/sql/. `db push` and
# `migrate diff` would DROP them because they're not in the schema. This script applies the
# schema diff with every DROP INDEX removed, then re-applies the idempotent SQL files in order.
#
# Usage: DATABASE_URL=postgres://… scripts/db-sync.sh [--dry-run]
# Files marked "NOT APPLIED AUTOMATICALLY" in their first lines (e.g. pg_cron setup that needs secrets) are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?Set DATABASE_URL}"
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"

diff_sql=$(npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script 2>/dev/null \
  | grep -v '^Loaded Prisma config' || true)
# Drop "-- DropIndex" blocks: the comment line and the DROP INDEX statement after it.
filtered=$(printf '%s\n' "$diff_sql" | awk '/^-- DropIndex/{skip=1; next} skip && /^DROP INDEX/{skip=0; next} {skip=0; print}')

if [[ "${1:-}" == "--dry-run" ]]; then
  printf '%s\n' "$filtered"
  exit 0
fi

if [[ -n "$(printf '%s' "$filtered" | tr -d '[:space:]')" && "$filtered" != *"This is an empty migration."* ]]; then
  printf '%s\n' "$filtered" | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q
  echo "schema: applied"
else
  echo "schema: already in sync"
fi

for f in prisma/sql/*.sql; do
  if [[ "$f" == *pg_cron* ]] || head -n 5 "$f" | grep -q "NOT APPLIED AUTOMATICALLY"; then
    echo "sql: skipped $f (apply by hand)"; continue
  fi
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null
  echo "sql: applied $f"
done

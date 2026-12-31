# Turning on Row Level Security in production

## What we built
Migration `enable_rls_on_all_public_tables` on the Supabase project `gokycdqcfvczsdjsnwqr` (2026-11-29).

## Decisions
- RLS on, **no policies**. Noviant reads and writes only through the service role and Prisma's direct connection, which bypass RLS, so the app is unaffected while the public REST API (anon/authenticated keys) can no longer read or write any table.
- Every new table must get `ENABLE ROW LEVEL SECURITY` in its migration (see `prisma/sql/`).

## Gotchas
- Supabase's advisor then reports "RLS enabled, no policy" as INFO for each table. That is intended: deny-all for the public API.
- Remaining warnings: `public.match_chunks` has a mutable `search_path`, and the `vector` extension lives in `public`. Fixed by the hardening migration.

## How to test it
`get_advisors(security)` should show no ERROR-level lints, and the live site should still sign in and load data.

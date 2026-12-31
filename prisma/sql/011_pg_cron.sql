-- 011_pg_cron.sql — run the Noviant job runner every 5 minutes from Supabase (pg_cron + pg_net).
-- DOCUMENTED, NOT APPLIED AUTOMATICALLY. Vercel Hobby crons run at most once a day, so on Hobby this
-- is what makes scheduled syncs (CON-04) happen every few minutes. On Vercel Pro you can instead set
-- the vercel.json schedule to "*/5 * * * *" and skip this file.
--
-- 1. Supabase dashboard → Database → Extensions: enable pg_cron and pg_net (or run the CREATE lines).
-- 2. Store the endpoint and the secret in Vault (run once; values are NOT kept in this file):
--      select vault.create_secret('https://noviant.krishilagrawal.dev/api/cron/run', 'corely_cron_url');
--      select vault.create_secret('<same value as the CRON_SECRET env var on Vercel>', 'corely_cron_secret');
--    To rotate: select vault.update_secret(id, '<new>') with the id from vault.secrets.
-- 3. Run this file in the SQL editor. Check runs with:
--      select * from cron.job_run_details order by start_time desc limit 20;
--      select * from net._http_response order by created desc limit 20;

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'corely-run-jobs') THEN
    PERFORM cron.unschedule('corely-run-jobs');
  END IF;
END $$;

SELECT cron.schedule(
  'corely-run-jobs',
  '*/5 * * * *',
  $cron$
  SELECT net.http_post(
    url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'corely_cron_url'),
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'corely_cron_secret')
               ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $cron$
);

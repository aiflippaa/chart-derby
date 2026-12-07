/*
  # Chart Derby scheduler

  1. Scheduled job `chart-derby-tick` runs every 15 seconds and POSTs to the
     chart-derby function's /api/tick route. This opens races, snapshots start
     prices, records a sample every 15s, and settles finished races.
  2. Authentication: the secret is read from Supabase Vault at run time
     (`chart_derby_cron_secret`). No secret value appears in this file.
  3. Re-running this migration updates the existing job instead of duplicating it.
*/

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

SELECT cron.schedule(
  'chart-derby-tick',
  '15 seconds',
  $cmd$
  SELECT net.http_post(
    url := 'https://vonuxrqldetpcrkyeari.supabase.co/functions/v1/chart-derby/api/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'chart_derby_cron_secret' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
  $cmd$
);

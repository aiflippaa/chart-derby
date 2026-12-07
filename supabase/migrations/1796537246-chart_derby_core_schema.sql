/*
  # Chart Derby core schema

  1. New Tables
    - `derby_races` — one row per 7-minute race slot
      - `id` (bigint, primary key) = floor(epoch_ms / 420000), so the clock is fixed and deterministic
      - `opens_at`, `starts_at`, `ends_at` (timestamptz) — 2 min betting, 5 min race
      - `status` (text) — betting | racing | finished | cancelled
      - `horses` (jsonb) — [{address, symbol, name, image}]
      - `start_prices`, `end_prices` (jsonb) — {address: usd_price}
      - `results` (jsonb) — [{address, change}] sorted best first
      - `winner_address` (text), `winner_change` (numeric)
      - `cancel_reason` (text)
    - `derby_price_samples` — price snapshot every 15s during a race
      - unique (race_id, slot) so concurrent ticks never double-write
    - `derby_api_cache` — shared 10 second cache for CoinGecko responses
  2. Security
    - RLS enabled on all tables with NO policies: only the server function
      (service role) can read or write. The browser never touches these tables.
  3. Functions
    - `derby_verify_cron_secret(text)` — lets the server function verify the
      internal scheduler's secret, which lives in Supabase Vault (never in code).
      Executable by service_role only.
  4. Vault
    - Creates a random internal scheduler secret in Vault if missing.
*/

CREATE TABLE IF NOT EXISTS derby_races (
  id bigint PRIMARY KEY,
  opens_at timestamptz NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'betting' CHECK (status IN ('betting', 'racing', 'finished', 'cancelled')),
  horses jsonb NOT NULL DEFAULT '[]'::jsonb,
  start_prices jsonb,
  end_prices jsonb,
  results jsonb,
  winner_address text,
  winner_change numeric,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS derby_price_samples (
  id bigserial PRIMARY KEY,
  race_id bigint NOT NULL REFERENCES derby_races(id) ON DELETE CASCADE,
  slot integer NOT NULL,
  sampled_at timestamptz NOT NULL DEFAULT now(),
  prices jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT derby_price_samples_race_slot_key UNIQUE (race_id, slot)
);

CREATE TABLE IF NOT EXISTS derby_api_cache (
  key text PRIMARY KEY,
  data jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'derby_races' AND indexname = 'idx_derby_races_status') THEN
    CREATE INDEX idx_derby_races_status ON derby_races(status);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_races' AND rowsecurity = true) THEN
    ALTER TABLE derby_races ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_price_samples' AND rowsecurity = true) THEN
    ALTER TABLE derby_price_samples ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_api_cache' AND rowsecurity = true) THEN
    ALTER TABLE derby_api_cache ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

-- Internal scheduler secret, generated inside the database (never in code)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'chart_derby_cron_secret') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'chart_derby_cron_secret',
      'Internal secret used by the Chart Derby pg_cron job to call /api/tick'
    );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.derby_verify_cron_secret(p_secret text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'chart_derby_cron_secret'
  LIMIT 1;
  RETURN v_secret IS NOT NULL AND p_secret IS NOT NULL AND v_secret = p_secret;
END;
$$;

REVOKE ALL ON FUNCTION public.derby_verify_cron_secret(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.derby_verify_cron_secret(text) FROM anon;
REVOKE ALL ON FUNCTION public.derby_verify_cron_secret(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.derby_verify_cron_secret(text) TO service_role;

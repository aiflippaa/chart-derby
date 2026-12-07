/*
  # Chart Derby custodial betting

  Bets are Derby USDC transfers from the player's wallet to a vault wallet whose
  key lives only in server secrets (VAULT_SECRET_KEY). The server records every
  bet, settles each race pro rata (no fee, ties split, refunds when cancelled or
  when nobody backed the winner) and pays winners automatically.

  1. Changes to `derby_races`
    - `bets_settled_at` (timestamptz) when payouts were computed for the race
    - `total_pool`, `winning_pool` (bigint, Derby USDC base units, 6 decimals)
    - `winners` (jsonb) lane indexes of every horse tied for first
    - Existing finished/cancelled races are marked settled (they had no bets)

  2. New tables
    - `derby_bets` one row per bet transfer, keyed by its Solana signature
      - status: accepted | rejected | won | lost | refunded
      - rejected bets (late, bad memo, over limit) get an automatic refund
    - `derby_payouts` one row per transfer the vault owes
      - payout_key makes every payout idempotent (never paid twice)
      - status: pending | sending | sent | failed, plus the payout signature
    - `derby_faucet_claims` one test USDC claim per wallet per UTC day

  3. Security
    - RLS enabled with NO policies on every table: only the server function
      (service role) reads or writes. The browser never touches these tables.
    - All functions are SECURITY DEFINER with an empty search_path and are
      executable by service_role only.

  4. Functions
    - derby_record_bet: validates and records a bet under a row lock on the race
    - derby_settle_bets: computes pro-rata payouts for one race, exactly once
    - derby_claim_payouts: hands pending payouts to one worker at a time
    - derby_stats, derby_leaderboard: public read models served by the API
*/

-- ---------- derby_races additions ----------
ALTER TABLE derby_races ADD COLUMN IF NOT EXISTS bets_settled_at timestamptz;
ALTER TABLE derby_races ADD COLUMN IF NOT EXISTS total_pool bigint NOT NULL DEFAULT 0;
ALTER TABLE derby_races ADD COLUMN IF NOT EXISTS winning_pool bigint NOT NULL DEFAULT 0;
ALTER TABLE derby_races ADD COLUMN IF NOT EXISTS winners jsonb;

-- Races that ended before betting existed have nothing to pay out.
UPDATE derby_races
SET bets_settled_at = now()
WHERE bets_settled_at IS NULL
  AND status IN ('finished', 'cancelled')
  AND NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_bets');

-- ---------- Bets ----------
CREATE TABLE IF NOT EXISTS derby_bets (
  id bigserial PRIMARY KEY,
  signature text NOT NULL UNIQUE,
  race_id bigint,
  wallet text NOT NULL,
  horse_index integer NOT NULL DEFAULT -1,
  amount bigint NOT NULL CHECK (amount >= 0),
  block_time timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'rejected', 'won', 'lost', 'refunded')),
  reject_reason text,
  payout bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_derby_bets_race ON derby_bets(race_id);
CREATE INDEX IF NOT EXISTS idx_derby_bets_wallet ON derby_bets(wallet);
CREATE INDEX IF NOT EXISTS idx_derby_bets_block_time ON derby_bets(block_time);

-- ---------- Payouts ----------
CREATE TABLE IF NOT EXISTS derby_payouts (
  id bigserial PRIMARY KEY,
  payout_key text NOT NULL UNIQUE,
  race_id bigint,
  wallet text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  kind text NOT NULL CHECK (kind IN ('win', 'refund')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  signature text,
  last_valid_block_height bigint,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_derby_payouts_status ON derby_payouts(status);
CREATE INDEX IF NOT EXISTS idx_derby_payouts_wallet ON derby_payouts(wallet);
CREATE INDEX IF NOT EXISTS idx_derby_payouts_race ON derby_payouts(race_id);

-- ---------- Faucet ----------
CREATE TABLE IF NOT EXISTS derby_faucet_claims (
  wallet text NOT NULL,
  day date NOT NULL,
  ip_hash text NOT NULL,
  signature text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, day)
);

CREATE INDEX IF NOT EXISTS idx_derby_faucet_day_ip ON derby_faucet_claims(day, ip_hash);

-- ---------- RLS: server only ----------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_bets' AND rowsecurity = true) THEN
    ALTER TABLE derby_bets ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_payouts' AND rowsecurity = true) THEN
    ALTER TABLE derby_payouts ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'derby_faucet_claims' AND rowsecurity = true) THEN
    ALTER TABLE derby_faucet_claims ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

-- ---------- Record a bet (idempotent, race row locked) ----------
CREATE OR REPLACE FUNCTION public.derby_record_bet(
  p_signature text,
  p_race_id bigint,
  p_wallet text,
  p_horse_index integer,
  p_amount bigint,
  p_block_time timestamptz,
  p_min bigint,
  p_max bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.derby_bets%ROWTYPE;
  v_race public.derby_races%ROWTYPE;
  v_reason text;
  v_wallet_total bigint;
  v_status text;
  v_inserted bigint;
BEGIN
  SELECT * INTO v_existing FROM public.derby_bets WHERE signature = p_signature;
  IF FOUND THEN
    RETURN jsonb_build_object('status', v_existing.status, 'reason', v_existing.reject_reason, 'duplicate', true);
  END IF;

  IF p_race_id IS NOT NULL THEN
    SELECT * INTO v_race FROM public.derby_races WHERE id = p_race_id FOR UPDATE;
  END IF;

  IF p_race_id IS NULL OR v_race.id IS NULL THEN
    v_reason := 'unknown_race';
  ELSIF v_race.bets_settled_at IS NOT NULL THEN
    v_reason := 'race_settled';
  ELSIF v_race.status = 'cancelled' THEN
    v_reason := 'race_cancelled';
  ELSIF p_block_time >= v_race.starts_at THEN
    v_reason := 'betting_closed';
  ELSIF p_horse_index < 0 OR p_horse_index >= jsonb_array_length(v_race.horses) THEN
    v_reason := 'bad_horse';
  ELSIF p_amount < p_min OR p_amount > p_max THEN
    v_reason := 'bad_amount';
  ELSE
    SELECT COALESCE(sum(amount), 0) INTO v_wallet_total
    FROM public.derby_bets
    WHERE race_id = p_race_id AND wallet = p_wallet AND status = 'accepted';
    IF v_wallet_total + p_amount > p_max THEN
      v_reason := 'over_limit';
    END IF;
  END IF;

  v_status := CASE WHEN v_reason IS NULL THEN 'accepted' ELSE 'rejected' END;

  INSERT INTO public.derby_bets (signature, race_id, wallet, horse_index, amount, block_time, status, reject_reason, payout)
  VALUES (
    p_signature, p_race_id, p_wallet, COALESCE(p_horse_index, -1), p_amount, p_block_time, v_status, v_reason,
    CASE WHEN v_reason IS NULL THEN 0 ELSE p_amount END
  )
  ON CONFLICT (signature) DO NOTHING
  RETURNING id INTO v_inserted;

  IF v_inserted IS NULL THEN
    SELECT * INTO v_existing FROM public.derby_bets WHERE signature = p_signature;
    RETURN jsonb_build_object('status', v_existing.status, 'reason', v_existing.reject_reason, 'duplicate', true);
  END IF;

  -- Anything we can't accept goes straight back to the sender.
  IF v_reason IS NOT NULL AND p_amount > 0 THEN
    INSERT INTO public.derby_payouts (payout_key, race_id, wallet, amount, kind)
    VALUES ('bet:' || p_signature, p_race_id, p_wallet, p_amount, 'refund')
    ON CONFLICT (payout_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('status', v_status, 'reason', v_reason, 'duplicate', false);
END;
$$;

-- ---------- Settle a race's bets exactly once ----------
CREATE OR REPLACE FUNCTION public.derby_settle_bets(p_race_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_race public.derby_races%ROWTYPE;
  v_total bigint := 0;
  v_win bigint := 0;
  v_winners integer[] := '{}';
  v_max numeric;
  v_refund boolean;
  v_payouts integer := 0;
BEGIN
  SELECT * INTO v_race FROM public.derby_races WHERE id = p_race_id FOR UPDATE;
  IF NOT FOUND OR v_race.bets_settled_at IS NOT NULL OR v_race.status NOT IN ('finished', 'cancelled') THEN
    RETURN jsonb_build_object('settled', false);
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_total
  FROM public.derby_bets WHERE race_id = p_race_id AND status = 'accepted';

  IF v_race.status = 'finished' AND v_race.results IS NOT NULL AND jsonb_array_length(v_race.results) > 0 THEN
    SELECT max((r->>'change')::numeric) INTO v_max FROM jsonb_array_elements(v_race.results) r;

    SELECT COALESCE(array_agg((h.ord - 1)::integer ORDER BY h.ord), '{}') INTO v_winners
    FROM jsonb_array_elements(v_race.horses) WITH ORDINALITY AS h(val, ord)
    WHERE h.val->>'address' IN (
      SELECT r->>'address' FROM jsonb_array_elements(v_race.results) r
      WHERE (r->>'change')::numeric = v_max
    );
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_win
  FROM public.derby_bets
  WHERE race_id = p_race_id AND status = 'accepted' AND horse_index = ANY(v_winners);

  v_refund := v_race.status = 'cancelled' OR v_win = 0;

  IF v_refund THEN
    UPDATE public.derby_bets SET status = 'refunded', payout = amount
    WHERE race_id = p_race_id AND status = 'accepted';
  ELSE
    -- Pro rata, floored per bet, so the vault can never pay out more than it took in.
    UPDATE public.derby_bets
    SET status = CASE WHEN horse_index = ANY(v_winners) THEN 'won' ELSE 'lost' END,
        payout = CASE WHEN horse_index = ANY(v_winners)
                      THEN floor(amount::numeric * v_total::numeric / v_win::numeric)::bigint
                      ELSE 0 END
    WHERE race_id = p_race_id AND status = 'accepted';
  END IF;

  INSERT INTO public.derby_payouts (payout_key, race_id, wallet, amount, kind)
  SELECT 'race:' || p_race_id || ':' || b.wallet, p_race_id, b.wallet, sum(b.payout),
         CASE WHEN v_refund THEN 'refund' ELSE 'win' END
  FROM public.derby_bets b
  WHERE b.race_id = p_race_id AND b.status IN ('won', 'refunded')
  GROUP BY b.wallet
  HAVING sum(b.payout) > 0
  ON CONFLICT (payout_key) DO NOTHING;
  GET DIAGNOSTICS v_payouts = ROW_COUNT;

  UPDATE public.derby_races
  SET bets_settled_at = now(),
      total_pool = v_total,
      winning_pool = v_win,
      winners = to_jsonb(v_winners),
      updated_at = now()
  WHERE id = p_race_id;

  RETURN jsonb_build_object(
    'settled', true, 'total_pool', v_total, 'winning_pool', v_win,
    'winners', to_jsonb(v_winners), 'refund', v_refund, 'payouts', v_payouts
  );
END;
$$;

-- ---------- Hand pending payouts to one worker ----------
CREATE OR REPLACE FUNCTION public.derby_claim_payouts(p_limit integer)
RETURNS SETOF public.derby_payouts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.derby_payouts p
  SET status = 'sending', attempts = p.attempts + 1, signature = NULL, updated_at = now()
  WHERE p.id IN (
    SELECT q.id FROM public.derby_payouts q
    WHERE q.status = 'pending'
      -- Back off retries: 15s per previous attempt, capped at 5 minutes.
      AND q.updated_at <= now() - make_interval(secs => LEAST(300, q.attempts * 15))
    ORDER BY q.id
    LIMIT GREATEST(1, LEAST(p_limit, 20))
    FOR UPDATE SKIP LOCKED
  )
  RETURNING p.*;
END;
$$;

-- ---------- Read models ----------
CREATE OR REPLACE FUNCTION public.derby_stats()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'races_run', (SELECT count(*) FROM public.derby_races WHERE status = 'finished'),
    'total_bets', (SELECT count(*) FROM public.derby_bets WHERE status <> 'rejected'),
    'total_wagered', (SELECT COALESCE(sum(amount), 0) FROM public.derby_bets WHERE status <> 'rejected'),
    'unique_players', (SELECT count(DISTINCT wallet) FROM public.derby_bets WHERE status <> 'rejected')
  );
$$;

CREATE OR REPLACE FUNCTION public.derby_leaderboard(p_since timestamptz, p_limit integer)
RETURNS TABLE (wallet text, bets bigint, wins bigint, wagered numeric, returned numeric, net numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    b.wallet,
    count(*) AS bets,
    count(*) FILTER (WHERE b.status = 'won') AS wins,
    sum(b.amount)::numeric AS wagered,
    sum(b.payout)::numeric AS returned,
    (sum(b.payout) - sum(b.amount))::numeric AS net
  FROM public.derby_bets b
  WHERE b.status IN ('won', 'lost', 'refunded')
    AND (p_since IS NULL OR b.block_time >= p_since)
  GROUP BY b.wallet
  ORDER BY net DESC, wagered DESC
  LIMIT GREATEST(1, LEAST(p_limit, 100));
$$;

-- ---------- Grants: server only ----------
REVOKE ALL ON FUNCTION public.derby_record_bet(text, bigint, text, integer, bigint, timestamptz, bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.derby_settle_bets(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.derby_claim_payouts(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.derby_stats() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.derby_leaderboard(timestamptz, integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.derby_record_bet(text, bigint, text, integer, bigint, timestamptz, bigint, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.derby_settle_bets(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.derby_claim_payouts(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.derby_stats() TO service_role;
GRANT EXECUTE ON FUNCTION public.derby_leaderboard(timestamptz, integer) TO service_role;

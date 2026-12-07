/**
 * Chart Derby API client. The browser only ever talks to our own server
 * function: CoinGecko and the vault key stay server-side.
 */

export type Horse = {
  address: string;
  symbol: string;
  name: string;
  image: string | null;
};

export type PriceMap = Record<string, number>;

export type RaceStatus = 'betting' | 'racing' | 'finished' | 'cancelled';

export type RaceResult = { address: string; change: number };

export type Race = {
  id: number;
  opens_at: string;
  starts_at: string;
  ends_at: string;
  status: RaceStatus;
  horses: Horse[];
  start_prices: PriceMap | null;
  end_prices: PriceMap | null;
  results: RaceResult[] | null;
  winner_address: string | null;
  winner_change: number | null;
  cancel_reason: string | null;
  bets_settled_at?: string | null;
  total_pool?: number;
  winning_pool?: number;
  winners?: number[] | null;
};

export type Sample = {
  slot: number;
  sampled_at: string;
  prices: PriceMap;
};

/** Amounts are Derby USDC base units (6 decimals). */
export type Pool = { total: number; bets: number; byHorse: number[] };

export type RaceState = {
  serverNow: number;
  config: { bettingMs: number; raceMs: number; cycleMs: number; sampleMs: number };
  betting?: { enabled: boolean };
  pools?: Record<number, Pool>;
  clock: { raceId: number; opensAt: string; startsAt: string; endsAt: string };
  current: Race | null;
  previous: Race | null;
  liveRaceId: number | null;
  samples: Sample[];
  livePrices: PriceMap | null;
};

export type BetStatus = 'accepted' | 'rejected' | 'won' | 'lost' | 'refunded';

export type Bet = {
  signature: string;
  race_id: number | null;
  wallet?: string;
  horse_index: number;
  amount: number;
  status: BetStatus;
  reject_reason: string | null;
  payout: number;
  block_time: string;
};

export type Payout = {
  id: number;
  race_id: number | null;
  wallet?: string;
  amount: number;
  kind: 'win' | 'refund';
  status: 'pending' | 'sending' | 'sent' | 'failed';
  signature: string | null;
  sent_at: string | null;
  created_at: string;
};

export type BettingConfig = {
  enabled: boolean;
  cluster: string;
  vault: string | null;
  vaultTokenAccount: string | null;
  mint: string | null;
  decimals: number;
  minBet: number;
  maxBet: number;
  faucetAmount: number;
  betCutoffMs: number;
};

export type Me = {
  wallet: string;
  balance: number;
  faucet: { claimedToday: boolean; nextAt: string };
  bets: Bet[];
  payouts: Payout[];
};

export type RaceProof = {
  bets: Bet[];
  payouts: Payout[];
  pool: Pool | null;
  vault: { cluster: string; vault: string; vaultTokenAccount: string; mint: string } | null;
};

/** Totals across every race. Amounts are Derby USDC base units. */
export type Stats = {
  races_run: number;
  total_bets: number;
  total_wagered: number;
  unique_players: number;
};

export type LeaderboardRange = 'today' | 'all';

export type LeaderboardRow = {
  wallet: string;
  bets: number;
  wins: number;
  wagered: number;
  returned: number;
  net: number; // returned − wagered, base units (can be negative)
};

export type BetResult = {
  status: BetStatus | 'pending' | 'failed' | 'ignored';
  signature: string;
  reason?: string | null;
};

/** Error carrying the server's stable code, with a message safe to show. */
export class DerbyApiError extends Error {
  constructor(message: string, public code?: string, public status?: number) {
    super(message);
  }
}

const API_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/chart-derby/api`;

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new DerbyApiError(body?.error ?? `Request failed (${res.status})`, body?.code, res.status);
  }
  return body as T;
}

async function getJson<T>(path: string): Promise<T> {
  return parse<T>(await fetch(`${API_BASE}${path}`, { cache: 'no-store' }));
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  return parse<T>(
    await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

export const fetchRaceState = () => getJson<RaceState>('/state');

export const fetchPastRaces = (limit = 30) =>
  getJson<{ races: Race[] }>(`/races?limit=${limit}`).then((r) => r.races);

export const fetchRace = (id: number) =>
  getJson<{ race: Race; samples: Sample[]; proof?: RaceProof }>(`/races/${id}`);

export const fetchBettingConfig = () => getJson<BettingConfig>('/config');

export const fetchMe = (wallet: string) => getJson<Me>(`/me?wallet=${encodeURIComponent(wallet)}`);

export const fetchStats = () => getJson<Stats>('/stats');

export const fetchLeaderboard = (range: LeaderboardRange) =>
  getJson<{ range: LeaderboardRange; rows: LeaderboardRow[] }>(`/leaderboard?range=${range}`).then((r) => r.rows);

export const claimFaucet = (wallet: string) =>
  postJson<{ ok: true; signature: string; amount: number; nextAt: string }>('/faucet', { wallet });

export const buildBet = (input: { wallet: string; raceId: number; horseIndex: number; amount: number }) =>
  postJson<{ transaction: string; closesAt: string }>('/bets/build', input);

export const submitBet = (transaction: string) => postJson<BetResult>('/bets/submit', { transaction });

export const confirmBet = (signature: string) => postJson<BetResult>('/bets/confirm', { signature });

// ---------- Formatting helpers ----------
export const USDC_UNIT = 1_000_000;

export function formatUsdc(base: number | null | undefined, digits = 2): string {
  if (base === null || base === undefined || !Number.isFinite(base)) return '0';
  return (base / USDC_UNIT).toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function shortAddress(address: string, size = 4): string {
  return `${address.slice(0, size)}…${address.slice(-size)}`;
}

export function explorerTx(signature: string, cluster = 'devnet'): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}

export function explorerAddress(address: string, cluster = 'devnet'): string {
  return `https://explorer.solana.com/address/${address}?cluster=${cluster}`;
}

/**
 * Chart Derby API (Supabase Edge Function "chart-derby")
 *
 * Routes (public URL: <SUPABASE_URL>/functions/v1/chart-derby/api/...):
 *   GET  /api/state        current race, previous race, samples, live prices (public)
 *   GET  /api/races        past races with winners (public)
 *   GET  /api/races/:id    one race with its price samples (public)
 *   GET  /api/health       live CoinGecko check with CoinGecko's own error text (public, no key)
 *   GET  /api/config       betting config: vault, Derby USDC mint, limits (public)
 *   GET  /api/stats        races run, bets, wagered, players (public)
 *   GET  /api/leaderboard  ?range=today|all, net winnings by wallet (public)
 *   GET  /api/me           ?wallet=<address> balance, faucet, bets, payouts (public data)
 *   POST /api/faucet       { wallet } -> 100 test Derby USDC, once per wallet per UTC day
 *   POST /api/bets/build   { wallet, raceId, horseIndex, amount } -> vault-fee-paid transfer to sign
 *   POST /api/bets/submit  { transaction } signed by the player -> sent, confirmed, recorded
 *   POST /api/bets/confirm { signature } re-check a bet that was still pending
 *   POST /api/tick         advance any due race, settle bets, send payouts (protected)
 *       - outside cron: header `x-tick-secret: <TICK_SECRET>`
 *       - internal pg_cron: header `x-cron-secret` (verified against Supabase Vault)
 *
 * CoinGecko is only ever called from here, with COINGECKO_API_KEY from secrets.
 *
 * Betting is CUSTODIAL: bets are Derby USDC transfers into a vault wallet whose
 * key lives only in the VAULT_SECRET_KEY secret. The vault also pays every
 * network fee, so players never need SOL.
 */
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { Buffer } from "node:buffer";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "npm:@solana/web3.js@1.98.2";
import {
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToCheckedInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptMint,
} from "npm:@solana/spl-token@0.4.13";
import bs58 from "npm:bs58@6.0.0";
import { makeBackground } from "./background.ts";
import { makeReadModels } from "./readModels.ts";
import { CG_BASE, CoinGeckoError, cgFetch, cgLastError } from "./coingecko.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

// ---------- Race clock ----------
const BETTING_MS = 2 * 60_000;
const RACE_MS = 5 * 60_000;
const CYCLE_MS = BETTING_MS + RACE_MS; // 7 minutes
const SAMPLE_MS = 15_000;
const FINAL_SLOT = RACE_MS / SAMPLE_MS; // 20
const START_GRACE_MS = 60_000; // max lateness for a valid start snapshot
const END_GRACE_MS = 60_000; // max lateness for a valid finish snapshot
const CACHE_MS = 10_000;
const HORSE_COUNT = 5;
const MIN_HORSES = 3;
const LAZY_ADVANCE_MS = 5_000;

// ---------- CoinGecko (client in ./coingecko.ts) ----------
const SOL_MINT = "So11111111111111111111111111111111111111112";
const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC
]);
const STABLE_SYMBOLS = new Set([
  "USDC", "USDT", "PYUSD", "USDS", "USDE", "DAI", "USDH", "UXD", "FDUSD",
  "EURC", "USD1", "USDG", "USDY", "SUSD", "USDX", "USDV", "TUSD", "BUSD",
]);
const SOL_SYMBOLS = new Set(["SOL", "WSOL"]);

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

type Horse = { address: string; symbol: string; name: string; image: string | null };
type PriceMap = Record<string, number>;
type RaceRow = {
  id: number;
  opens_at: string;
  starts_at: string;
  ends_at: string;
  status: "betting" | "racing" | "finished" | "cancelled";
  horses: Horse[];
  start_prices: PriceMap | null;
  end_prices: PriceMap | null;
  results: { address: string; change: number }[] | null;
  winner_address: string | null;
  winner_change: number | null;
  cancel_reason: string | null;
  bets_settled_at?: string | null;
  total_pool?: number;
  winning_pool?: number;
  winners?: number[] | null;
};

const RACE_COLS =
  "id, opens_at, starts_at, ends_at, status, horses, start_prices, end_prices, results, winner_address, winner_change, cancel_reason, bets_settled_at, total_pool, winning_pool, winners";

/** Error with a stable code and a message that is safe to show players. */
class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extra },
  });
}

function slotTimes(id: number) {
  const opens = id * CYCLE_MS;
  return { opens, starts: opens + BETTING_MS, ends: opens + CYCLE_MS };
}

// ---------- 10s shared cache (memory + database) ----------
const memCache = new Map<string, { at: number; data: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

async function cached<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const mem = memCache.get(key);
  if (mem && Date.now() - mem.at < CACHE_MS) return mem.data as T;
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const p = (async () => {
    const { data: row } = await supabase
      .from("derby_api_cache")
      .select("data, fetched_at")
      .eq("key", key)
      .maybeSingle();
    if (row) {
      const at = new Date(row.fetched_at).getTime();
      if (Date.now() - at < CACHE_MS) {
        memCache.set(key, { at, data: row.data });
        return row.data as T;
      }
    }
    const fresh = await fetcher();
    const at = Date.now();
    memCache.set(key, { at, data: fresh });
    await supabase
      .from("derby_api_cache")
      .upsert({ key, data: fresh, fetched_at: new Date(at).toISOString() });
    return fresh;
  })().finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p as Promise<T>;
}


function isExcluded(address: string, symbol: string) {
  const sym = symbol.toUpperCase();
  if (address === SOL_MINT || SOL_SYMBOLS.has(sym)) return true;
  if (STABLE_MINTS.has(address) || STABLE_SYMBOLS.has(sym)) return true;
  return false;
}

function cleanImage(url: unknown): string | null {
  if (typeof url !== "string" || !url.startsWith("http") || url.includes("missing")) return null;
  return url;
}

const BLOCKED_NAME = /p\W*[e3=*]?\W*n\W*[i1!]\W*s|fuck|shit|nigg|fag|rape|porn|pussy|cock|dick|cum\b|\bsex|tits|\bass\b|retard|hitler|nazi/i;
const MIN_LIQUIDITY_USD = 50_000;
const MIN_VOLUME_USD = 25_000;

/** Top trending Solana pools -> 5 unique base tokens: no stables, no SOL, no offensive names, real liquidity first. */
async function getHorses(): Promise<Horse[]> {
  return cached<Horse[]>("horses:solana:v2", async () => {
    const body = await cgFetch("/onchain/networks/solana/trending_pools?include=base_token&page=1");
    const tokens = new Map<string, Record<string, unknown>>();
    for (const inc of body?.included ?? []) {
      if (inc?.type === "token") tokens.set(inc.id, inc.attributes ?? {});
    }
    type Cand = Horse & { liquid: boolean };
    const cands: Cand[] = [];
    const seen = new Set<string>();
    for (const pool of body?.data ?? []) {
      const tokenId: string | undefined = pool?.relationships?.base_token?.data?.id;
      if (!tokenId) continue;
      const attrs = tokens.get(tokenId) ?? {};
      const address = String(attrs.address ?? tokenId.replace(/^solana_/, ""));
      const symbol = String(attrs.symbol ?? "").trim();
      const name = String(attrs.name ?? symbol);
      if (!address || seen.has(address) || isExcluded(address, symbol)) continue;
      if (BLOCKED_NAME.test(symbol) || BLOCKED_NAME.test(name)) continue;
      seen.add(address);
      const reserve = Number(pool?.attributes?.reserve_in_usd ?? 0);
      const vol = Number(pool?.attributes?.volume_usd?.h24 ?? 0);
      cands.push({
        address,
        symbol: symbol || address.slice(0, 4),
        name,
        image: cleanImage(attrs.image_url),
        liquid: reserve >= MIN_LIQUIDITY_USD && vol >= MIN_VOLUME_USD,
      });
    }
    const ordered = [...cands.filter((c) => c.liquid), ...cands.filter((c) => !c.liquid)];
    return ordered.slice(0, HORSE_COUNT).map(({ liquid: _l, ...h }) => h);
  });
}

/** One call for all horses. */
async function getPrices(addresses: string[]): Promise<PriceMap> {
  const sorted = [...new Set(addresses)].sort();
  return cached<PriceMap>(`prices:${sorted.join(",")}`, async () => {
    const body = await cgFetch(`/onchain/simple/networks/solana/token_price/${sorted.join(",")}`);
    const raw: Record<string, unknown> = body?.data?.attributes?.token_prices ?? {};
    const lower = new Map(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
    const out: PriceMap = {};
    for (const a of sorted) {
      const v = Number(raw[a] ?? lower.get(a.toLowerCase()));
      if (Number.isFinite(v) && v > 0) out[a] = v;
    }
    return out;
  });
}

function hasAll(prices: PriceMap | null | undefined, addresses: string[]): prices is PriceMap {
  return !!prices && addresses.every((a) => Number(prices[a]) > 0);
}

// ---------- Race engine ----------
async function cancelRace(id: number, reason: string, log: string[]) {
  await supabase
    .from("derby_races")
    .update({ status: "cancelled", cancel_reason: reason, updated_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["betting", "racing"]);
  log.push(`race ${id}: cancelled (${reason})`);
}

async function insertSample(raceId: number, slot: number, prices: PriceMap) {
  await supabase
    .from("derby_price_samples")
    .upsert({ race_id: raceId, slot, prices }, { onConflict: "race_id,slot", ignoreDuplicates: true });
}

async function advanceRace(race: RaceRow, now: number, log: string[]) {
  const t = slotTimes(race.id);
  const addresses = race.horses.map((h) => h.address);

  if (race.status === "betting") {
    if (now < t.starts) return;
    if (now > t.starts + START_GRACE_MS) {
      return cancelRace(race.id, "No price snapshot at the starting gate", log);
    }
    let prices: PriceMap;
    try {
      prices = await getPrices(addresses);
    } catch (e) {
      log.push(`race ${race.id}: start price fetch failed, will retry (${(e as Error).message})`);
      return;
    }
    if (!hasAll(prices, addresses)) {
      log.push(`race ${race.id}: incomplete start prices, will retry`);
      return;
    }
    const startPrices: PriceMap = Object.fromEntries(addresses.map((a) => [a, prices[a]]));
    const { data: started } = await supabase
      .from("derby_races")
      .update({ status: "racing", start_prices: startPrices, updated_at: new Date().toISOString() })
      .eq("id", race.id)
      .eq("status", "betting")
      .select("id")
      .maybeSingle();
    if (started) {
      await insertSample(race.id, 0, startPrices);
      log.push(`race ${race.id}: started`);
    }
    return;
  }

  if (race.status !== "racing") return;

  if (now >= t.ends) {
    let endPrices: PriceMap | null = null;
    if (now <= t.ends + END_GRACE_MS) {
      try {
        const p = await getPrices(addresses);
        if (hasAll(p, addresses)) endPrices = Object.fromEntries(addresses.map((a) => [a, p[a]]));
      } catch (e) {
        log.push(`race ${race.id}: end price fetch failed (${(e as Error).message})`);
      }
    }
    if (!endPrices) {
      // Fallback: a sample taken in the last 30s of the race is a fair finish line.
      const { data: last } = await supabase
        .from("derby_price_samples")
        .select("sampled_at, prices")
        .eq("race_id", race.id)
        .order("slot", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (last && new Date(last.sampled_at).getTime() >= t.ends - 30_000 && hasAll(last.prices, addresses)) {
        endPrices = last.prices as PriceMap;
      }
    }
    if (!endPrices) {
      if (now > t.ends + END_GRACE_MS) return cancelRace(race.id, "No price snapshot at the finish line", log);
      return; // retry on next tick
    }
    const start = race.start_prices ?? {};
    if (!hasAll(start, addresses)) return cancelRace(race.id, "Missing start prices", log);

    const results = addresses
      .map((a) => ({ address: a, change: (endPrices![a] / start[a] - 1) * 100 }))
      .sort((x, y) => y.change - x.change);
    const winner = results[0];
    const { data: done } = await supabase
      .from("derby_races")
      .update({
        status: "finished",
        end_prices: endPrices,
        results,
        winner_address: winner.address,
        winner_change: winner.change,
        updated_at: new Date().toISOString(),
      })
      .eq("id", race.id)
      .eq("status", "racing")
      .select("id")
      .maybeSingle();
    if (done) {
      await insertSample(race.id, FINAL_SLOT, endPrices);
      log.push(`race ${race.id}: finished, winner ${winner.address}`);
    }
    return;
  }

  // Mid-race sample every 15 seconds
  const slot = Math.floor((now - t.starts) / SAMPLE_MS);
  if (slot < 1 || slot >= FINAL_SLOT) return;
  const { data: exists } = await supabase
    .from("derby_price_samples")
    .select("id")
    .eq("race_id", race.id)
    .eq("slot", slot)
    .maybeSingle();
  if (exists) return;
  try {
    const prices = await getPrices(addresses);
    if (Object.keys(prices).length > 0) {
      await insertSample(race.id, slot, prices);
      log.push(`race ${race.id}: sample ${slot}`);
    }
  } catch (e) {
    log.push(`race ${race.id}: sample ${slot} failed (${(e as Error).message})`);
  }
}

async function ensureRaceOpen(id: number, now: number, log: string[]) {
  const { data: existing } = await supabase.from("derby_races").select("id").eq("id", id).maybeSingle();
  if (existing) return;

  const t = slotTimes(id);
  const base = {
    id,
    opens_at: new Date(t.opens).toISOString(),
    starts_at: new Date(t.starts).toISOString(),
    ends_at: new Date(t.ends).toISOString(),
  };
  const insertCancelled = async (reason: string) => {
    await supabase
      .from("derby_races")
      .upsert({ ...base, status: "cancelled", cancel_reason: reason }, { onConflict: "id", ignoreDuplicates: true });
    log.push(`race ${id}: cancelled at open (${reason})`);
  };

  if (now > t.starts + START_GRACE_MS) return insertCancelled("Race opened too late");

  let horses: Horse[] = [];
  try {
    horses = await getHorses();
  } catch (e) {
    log.push(`race ${id}: horse fetch failed (${(e as Error).message})`);
    const cgStatus = (e as { status?: number }).status;
    if (now >= t.starts) await insertCancelled(`Could not load trending tokens${cgStatus ? ` (CoinGecko ${cgStatus})` : ""}`);
    return; // otherwise retry next tick
  }
  if (horses.length < MIN_HORSES) {
    if (now >= t.starts) await insertCancelled("Not enough trending tokens");
    return;
  }

  const { data: inserted } = await supabase
    .from("derby_races")
    .upsert({ ...base, status: "betting", horses }, { onConflict: "id", ignoreDuplicates: true })
    .select(RACE_COLS)
    .maybeSingle();
  if (inserted) {
    log.push(`race ${id}: opened with ${horses.map((h) => h.symbol).join(", ")}`);
    if (now >= t.starts) await advanceRace(inserted as RaceRow, now, log);
  }
}

async function advance(now = Date.now()) {
  const log: string[] = [];
  const currentId = Math.floor(now / CYCLE_MS);

  // Settle older races first so finish snapshots are as close to the line as possible.
  const { data: active } = await supabase
    .from("derby_races")
    .select(RACE_COLS)
    .in("status", ["betting", "racing"])
    .lte("id", currentId)
    .order("id", { ascending: true });
  for (const race of (active ?? []) as RaceRow[]) {
    await advanceRace(race, now, log);
  }

  await ensureRaceOpen(currentId, now, log);
  return log;
}

let lastLazyAdvance = 0;

// ---------- Auth for /tick ----------
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function isTickAuthorized(req: Request) {
  const tickSecret = Deno.env.get("TICK_SECRET");
  const provided = req.headers.get("x-tick-secret");
  if (tickSecret && provided && safeEqual(provided, tickSecret)) return true;

  const cronSecret = req.headers.get("x-cron-secret");
  if (cronSecret) {
    const { data } = await supabase.rpc("derby_verify_cron_secret", { p_secret: cronSecret });
    return data === true;
  }
  return false;
}

// =====================================================================
// Custodial betting
// =====================================================================
// Money flow:
//   player wallet --(Derby USDC transfer + memo "derby:v1:<race>:<lane>")--> vault
//   vault --(automatic payout / refund)--> player wallet
// The vault key only exists in the VAULT_SECRET_KEY secret. The vault pays every
// network fee and is the mint authority of the test "Derby USDC" token.

const RPC_URL = Deno.env.get("SOLANA_RPC_URL") || "https://api.devnet.solana.com";
const CLUSTER = "devnet";
const USDC_DECIMALS = 6;
const UNIT = 1_000_000;
const MIN_BET = 1 * UNIT;
const MAX_BET = 100 * UNIT; // per wallet, per race
const FAUCET_AMOUNT = 100 * UNIT;
const FAUCET_PER_IP_PER_DAY = 5;
const BET_CUTOFF_MS = 3_000; // stop building/sending bets this close to the gate
const MINT_SEED = "derby-usdc-v1";
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const BET_MEMO = /^derby:v1:(\d{1,12}):(\d)$/;
const MIN_VAULT_SOL = 0.5 * LAMPORTS_PER_SOL; // ask for an airdrop below this
const PAYOUT_FLOOR_SOL = 0.01 * LAMPORTS_PER_SOL; // pause sends below this
const AIRDROP_LAMPORTS = 1 * LAMPORTS_PER_SOL;
const AIRDROP_EVERY_MS = 10 * 60_000;
const PAYOUT_BATCH = 8;
const MAX_PAYOUT_ATTEMPTS = 20;
const SETTLE_DELAY_MS = 20_000; // let in-flight bets land before settling

const connection = new Connection(RPC_URL, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

let vaultCache: Keypair | null | undefined;
function vaultKeypair(): Keypair | null {
  if (vaultCache !== undefined) return vaultCache;
  vaultCache = null;
  const raw = Deno.env.get("VAULT_SECRET_KEY")?.trim();
  if (!raw) return null;
  try {
    const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
    vaultCache = Keypair.fromSecretKey(bytes);
  } catch {
    console.error("VAULT_SECRET_KEY is set but is not a valid Solana secret key");
  }
  return vaultCache;
}

function bettingConfigured() {
  return vaultKeypair() !== null;
}

function requireVault(): Keypair {
  const v = vaultKeypair();
  if (!v) throw new ApiError(503, "betting_offline", "Betting is offline right now. Races still run as normal.");
  return v;
}

/** Derby USDC mint: derived from the vault, so no extra key is ever needed. */
let mintCache: PublicKey | null = null;
async function mintFor(vault: Keypair) {
  if (!mintCache) mintCache = await PublicKey.createWithSeed(vault.publicKey, MINT_SEED, TOKEN_PROGRAM_ID);
  return mintCache;
}

type Bank = { vault: Keypair; mint: PublicKey; vaultAta: PublicKey };
let bankReady = false;

/** Vault + mint + vault token account, creating the mint on first use. */
async function bank(): Promise<Bank> {
  const vault = requireVault();
  const mint = await mintFor(vault);
  const vaultAta = getAssociatedTokenAddressSync(mint, vault.publicKey);
  if (!bankReady) {
    await ensureMintAndVaultAta(vault, mint, vaultAta);
    bankReady = true;
  }
  return { vault, mint, vaultAta };
}

async function ensureMintAndVaultAta(vault: Keypair, mint: PublicKey, vaultAta: PublicKey) {
  const [mintInfo, ataInfo] = await connection.getMultipleAccountsInfo([mint, vaultAta]);
  if (mintInfo && ataInfo) return;
  await ensureVaultSol(vault);
  const tx = new Transaction();
  if (!mintInfo) {
    const lamports = await getMinimumBalanceForRentExemptMint(connection);
    tx.add(
      SystemProgram.createAccountWithSeed({
        fromPubkey: vault.publicKey,
        newAccountPubkey: mint,
        basePubkey: vault.publicKey,
        seed: MINT_SEED,
        lamports,
        space: MINT_SIZE,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMint2Instruction(mint, USDC_DECIMALS, vault.publicKey, null),
    );
  }
  tx.add(createAssociatedTokenAccountIdempotentInstruction(vault.publicKey, vaultAta, vault.publicKey, mint));
  try {
    await sendAndConfirm(await prepareVaultTx(tx, vault));
    console.log(`Derby USDC ready: mint ${mint.toBase58()}`);
  } catch (e) {
    // Another worker may have created it at the same moment.
    const [m2, a2] = await connection.getMultipleAccountsInfo([mint, vaultAta]);
    if (!m2 || !a2) {
      console.error("mint bootstrap failed", e);
      throw new ApiError(503, "betting_starting", "Betting is warming up. Try again in a minute.");
    }
  }
}

type Prepared = { raw: Uint8Array; signature: string; blockhash: string; lastValidBlockHeight: number };

async function prepareVaultTx(tx: Transaction, vault: Keypair): Promise<Prepared> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.feePayer = vault.publicKey;
  tx.recentBlockhash = blockhash;
  tx.sign(vault);
  return { raw: tx.serialize(), signature: bs58.encode(tx.signature!), blockhash, lastValidBlockHeight };
}

async function sendAndConfirm(p: Prepared) {
  await connection.sendRawTransaction(p.raw, { skipPreflight: false, maxRetries: 5 });
  const res = await connection.confirmTransaction(
    { signature: p.signature, blockhash: p.blockhash, lastValidBlockHeight: p.lastValidBlockHeight },
    "confirmed",
  );
  if (res.value.err) throw new Error(`Transaction failed: ${JSON.stringify(res.value.err)}`);
  return p.signature;
}

async function waitForSignatures(sigs: string[], timeoutMs: number) {
  const out = new Map<string, "confirmed" | "failed" | "unknown">(sigs.map((s) => [s, "unknown"]));
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const open = sigs.filter((s) => out.get(s) === "unknown");
    if (!open.length) break;
    const { value } = await connection.getSignatureStatuses(open);
    value.forEach((st, i) => {
      if (st?.err) out.set(open[i], "failed");
      else if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        out.set(open[i], "confirmed");
      }
    });
    if (sigs.every((s) => out.get(s) !== "unknown")) break;
    await sleep(1_200);
  }
  return out;
}

/** Devnet only: ask the faucet for SOL when the vault runs low (throttled). */
let lastAirdropAt = 0;
async function ensureVaultSol(vault: Keypair, log: string[] = []) {
  const balance = await connection.getBalance(vault.publicKey, "confirmed");
  if (balance >= MIN_VAULT_SOL) return balance;
  if (Date.now() - lastAirdropAt < AIRDROP_EVERY_MS) return balance;
  const { data: last } = await supabase
    .from("derby_api_cache")
    .select("fetched_at")
    .eq("key", "vault:airdrop")
    .maybeSingle();
  if (last && Date.now() - Date.parse(last.fetched_at) < AIRDROP_EVERY_MS) return balance;
  lastAirdropAt = Date.now();
  await supabase
    .from("derby_api_cache")
    .upsert({ key: "vault:airdrop", data: { at: lastAirdropAt }, fetched_at: new Date().toISOString() });
  try {
    const sig = await connection.requestAirdrop(vault.publicKey, AIRDROP_LAMPORTS);
    log.push(`vault low on SOL (${balance / LAMPORTS_PER_SOL}), airdrop requested ${sig}`);
  } catch (e) {
    log.push(`vault low on SOL (${balance / LAMPORTS_PER_SOL}), airdrop refused: ${errMsg(e)}`);
  }
  return balance;
}

function memoIx(text: string, signer: PublicKey) {
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(text, "utf8"),
  });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

function parseWallet(v: unknown): PublicKey {
  const bad = new ApiError(400, "bad_wallet", "That wallet address doesn't look right.");
  if (typeof v !== "string" || v.length < 32 || v.length > 44) throw bad;
  try {
    const pk = new PublicKey(v);
    if (!PublicKey.isOnCurve(pk.toBytes())) throw bad;
    return pk;
  } catch {
    throw bad;
  }
}

function parseAmount(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ApiError(400, "bad_amount", "Enter how much Derby USDC to bet.");
  const base = Math.round(n * UNIT);
  if (base < MIN_BET || base > MAX_BET) {
    throw new ApiError(400, "bad_amount", `Bets are ${MIN_BET / UNIT} to ${MAX_BET / UNIT} Derby USDC.`);
  }
  return base;
}

const fmtUsdc = (base: number | bigint) =>
  (Number(base) / UNIT).toLocaleString("en-US", { maximumFractionDigits: 2 });

function utcDay(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

function nextUtcMidnight() {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function tokenBalance(ata: PublicKey): Promise<bigint> {
  try {
    const r = await connection.getTokenAccountBalance(ata, "confirmed");
    return BigInt(r.value.amount);
  } catch {
    return 0n; // account doesn't exist yet
  }
}

/** Turn RPC send failures into something a player can act on. */
function friendlySendError(e: unknown): ApiError {
  const logs = e instanceof SendTransactionError ? (e.logs ?? []).join(" ") : "";
  const text = `${errMsg(e)} ${logs}`.toLowerCase();
  if (text.includes("insufficient funds")) {
    return new ApiError(400, "insufficient_usdc", "Not enough Derby USDC in your wallet for that bet.");
  }
  if (text.includes("blockhash not found") || text.includes("block height exceeded")) {
    return new ApiError(409, "expired", "That took too long to approve. Please place the bet again.");
  }
  if (text.includes("no record of a prior credit")) {
    return new ApiError(503, "vault_low_sol", "Betting is paused while the house tops up its network fees. Try again in a minute.");
  }
  console.error("send failed", e);
  return new ApiError(502, "send_failed", "The network didn't accept the bet. No USDC left your wallet. Please try again.");
}

// ---------- Faucet ----------
async function handleFaucet(req: Request) {
  const body = await readJson(req);
  const owner = parseWallet(body.wallet);
  const wallet = owner.toBase58();
  const { vault, mint } = await bank();
  const day = utcDay();
  const nextAt = nextUtcMidnight();

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const ipHash = await sha256Hex(`${ip}|${vault.publicKey.toBase58()}`);
  const { count } = await supabase
    .from("derby_faucet_claims")
    .select("wallet", { count: "exact", head: true })
    .eq("day", day)
    .eq("ip_hash", ipHash);
  if ((count ?? 0) >= FAUCET_PER_IP_PER_DAY) {
    throw new ApiError(429, "faucet_ip_limit", "Too many faucet claims from this network today. Try again tomorrow.", { nextAt });
  }

  const { error: claimErr } = await supabase.from("derby_faucet_claims").insert({ wallet, day, ip_hash: ipHash });
  if (claimErr) {
    if (claimErr.code === "23505") {
      throw new ApiError(429, "faucet_claimed", "You already claimed today's 100 Derby USDC. It resets at midnight UTC.", { nextAt });
    }
    throw claimErr;
  }

  try {
    const sol = await ensureVaultSol(vault);
    if (sol < PAYOUT_FLOOR_SOL) throw new Error("vault low on SOL");
    const ata = getAssociatedTokenAddressSync(mint, owner);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(vault.publicKey, ata, owner, mint),
      createMintToCheckedInstruction(mint, ata, vault.publicKey, FAUCET_AMOUNT, USDC_DECIMALS),
    );
    const signature = await sendAndConfirm(await prepareVaultTx(tx, vault));
    await supabase.from("derby_faucet_claims").update({ signature }).eq("wallet", wallet).eq("day", day);
    return json({ ok: true, signature, amount: FAUCET_AMOUNT, nextAt });
  } catch (e) {
    // Nothing was sent, so give the claim back.
    await supabase.from("derby_faucet_claims").delete().eq("wallet", wallet).eq("day", day).is("signature", null);
    console.error("faucet failed", e);
    throw new ApiError(503, "faucet_failed", "The faucet couldn't send right now. Please try again in a minute.");
  }
}

// ---------- Bets ----------
type BetRace = { id: number; status: string; starts_at: string; horses: Horse[] };

async function openRaceForBet(raceId: number, horseIndex: number): Promise<BetRace> {
  if (!Number.isSafeInteger(raceId)) throw new ApiError(400, "unknown_race", "That race doesn't exist.");
  const { data: race } = await supabase
    .from("derby_races")
    .select("id, status, starts_at, horses")
    .eq("id", raceId)
    .maybeSingle();
  if (!race) throw new ApiError(404, "unknown_race", "That race doesn't exist.");
  if (race.status !== "betting" || Date.now() > Date.parse(race.starts_at) - BET_CUTOFF_MS) {
    throw new ApiError(409, "betting_closed", "Betting has closed for this race. Catch the next one.");
  }
  if (!Number.isInteger(horseIndex) || horseIndex < 0 || horseIndex >= (race.horses as Horse[]).length) {
    throw new ApiError(400, "bad_horse", "Pick a horse from this race.");
  }
  return race as BetRace;
}

async function walletRaceTotal(raceId: number, wallet: string) {
  const { data } = await supabase
    .from("derby_bets")
    .select("amount")
    .eq("race_id", raceId)
    .eq("wallet", wallet)
    .eq("status", "accepted");
  return (data ?? []).reduce((s, r) => s + Number(r.amount), 0);
}

async function assertUnderLimit(raceId: number, wallet: string, amount: number) {
  const already = await walletRaceTotal(raceId, wallet);
  if (already + amount > MAX_BET) {
    const left = Math.max(0, MAX_BET - already);
    throw new ApiError(
      400,
      "over_limit",
      left > 0
        ? `Max ${fmtUsdc(MAX_BET)} Derby USDC per race. You can add ${fmtUsdc(left)} more.`
        : `You've hit the ${fmtUsdc(MAX_BET)} Derby USDC limit for this race.`,
    );
  }
}

/** Builds the bet transfer. The vault is fee payer; the player signs first. */
async function handleBetBuild(req: Request) {
  const body = await readJson(req);
  const owner = parseWallet(body.wallet);
  const wallet = owner.toBase58();
  const raceId = Number(body.raceId);
  const horseIndex = Number(body.horseIndex);
  const amount = parseAmount(body.amount);
  const race = await openRaceForBet(raceId, horseIndex);
  const { vault, mint, vaultAta } = await bank();

  const playerAta = getAssociatedTokenAddressSync(mint, owner);
  const balance = await tokenBalance(playerAta);
  if (balance < BigInt(amount)) {
    throw new ApiError(
      400,
      "insufficient_usdc",
      balance === 0n
        ? "You need Derby USDC first. Grab 100 free from the faucet."
        : `Not enough Derby USDC. You have ${fmtUsdc(balance)}.`,
    );
  }
  await assertUnderLimit(raceId, wallet, amount);

  const sol = await ensureVaultSol(vault);
  if (sol < PAYOUT_FLOOR_SOL) {
    throw new ApiError(503, "vault_low_sol", "Betting is paused while the house tops up its network fees. Try again in a minute.");
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: vault.publicKey, blockhash, lastValidBlockHeight }).add(
    createTransferCheckedInstruction(playerAta, mint, vaultAta, owner, BigInt(amount), USDC_DECIMALS),
    memoIx(`derby:v1:${raceId}:${horseIndex}`, owner),
  );
  return json({
    transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
    raceId,
    horseIndex,
    amount,
    closesAt: race.starts_at,
  });
}

/** Strictly checks a player-signed bet before the vault adds its fee signature. */
// Wallets may add safety or fee instructions (Solflare transaction protection,
// compute budget). Those are allowed as long as they cannot move funds or make
// the vault sign for anything beyond the network fee.
const COMPUTE_BUDGET_ID = new PublicKey("ComputeBudget111111111111111111111111111111");
const LIGHTHOUSE_ID = new PublicKey("L2TExMFKdjpN9kozasaurPtRpbs6nc3FvcBGe8Fn5Cw");
const MAX_PRIORITY_MICROLAMPORTS = 200_000n;

function inspectBetTx(tx: Transaction, vaultPk: PublicKey, mint: PublicKey, vaultAta: PublicKey) {
  const bad = (why: string) => {
    console.log("bet tx rejected:", why, tx.instructions.map((ix) => ix.programId.toBase58()).join(","));
    return new ApiError(400, "bad_transaction", "That bet doesn't match what we built. Please place it again.");
  };
  if (!tx.feePayer?.equals(vaultPk)) throw bad("fee payer");
  if (tx.signatures.length !== 2) throw bad(`signers ${tx.signatures.length}`);

  const core: TransactionInstruction[] = [];
  for (const ix of tx.instructions) {
    if (ix.programId.equals(COMPUTE_BUDGET_ID)) {
      const d = Buffer.from(ix.data);
      if (d[0] === 3 && d.length >= 9 && d.readBigUInt64LE(1) > MAX_PRIORITY_MICROLAMPORTS) throw bad("priority fee");
      if (![1, 2, 3, 4].includes(d[0])) throw bad("compute budget type");
      continue;
    }
    if (ix.programId.equals(LIGHTHOUSE_ID)) {
      for (const k of ix.keys) if (k.pubkey.equals(vaultPk) && (k.isSigner || k.isWritable)) throw bad("guard uses vault");
      continue;
    }
    // The vault must never be asked to authorize anything except the network fee.
    for (const k of ix.keys) if (k.pubkey.equals(vaultPk)) throw bad("vault in instruction");
    core.push(ix);
  }
  if (core.length !== 2) throw bad(`core ${core.length}`);

  const xfer = core.find((ix) => ix.programId.equals(TOKEN_PROGRAM_ID));
  const memo = core.find((ix) => ix.programId.equals(MEMO_PROGRAM_ID));
  if (!xfer || !memo || xfer.keys.length !== 4) throw bad("transfer/memo");
  const data = Buffer.from(xfer.data);
  if (data.length !== 10 || data[0] !== 12 || data[9] !== USDC_DECIMALS) throw bad("transfer data"); // TransferChecked
  const [source, m, dest, owner] = xfer.keys.map((k) => k.pubkey);
  if (!m.equals(mint) || !dest.equals(vaultAta) || source.equals(vaultAta) || !xfer.keys[3].isSigner) throw bad("transfer accounts");
  const amount = Number(data.readBigUInt64LE(1));
  if (amount < MIN_BET || amount > MAX_BET) throw bad("amount");

  if (memo.keys.length !== 1 || !memo.keys[0].pubkey.equals(owner)) throw bad("memo signer");
  const match = BET_MEMO.exec(Buffer.from(memo.data).toString("utf8"));
  if (!match) throw bad("memo text");
  return { owner, amount, raceId: Number(match[1]), horseIndex: Number(match[2]) };
}

async function handleBetSubmit(req: Request) {
  const body = await readJson(req);
  if (typeof body.transaction !== "string" || body.transaction.length > 4_000) {
    throw new ApiError(400, "bad_transaction", "Missing the signed bet.");
  }
  let tx: Transaction;
  try {
    tx = Transaction.from(Buffer.from(body.transaction, "base64"));
  } catch {
    throw new ApiError(400, "bad_transaction", "That bet couldn't be read. Please place it again.");
  }
  const { vault, mint, vaultAta } = await bank();
  const bet = inspectBetTx(tx, vault.publicKey, mint, vaultAta);
  const wallet = bet.owner.toBase58();

  // Re-check the window and the limit right before money moves.
  await openRaceForBet(bet.raceId, bet.horseIndex);
  await assertUnderLimit(bet.raceId, wallet, bet.amount);

  const playerSig = tx.signatures.find((s) => s.publicKey.equals(bet.owner));
  if (!playerSig?.signature) throw new ApiError(400, "unsigned", "Your wallet didn't sign the bet.");
  tx.partialSign(vault);
  if (!tx.verifySignatures(true)) {
    throw new ApiError(400, "bad_signature", "The bet signature didn't check out. Please place it again.");
  }
  const signature = bs58.encode(tx.signature!);

  try {
    await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 5 });
  } catch (e) {
    throw friendlySendError(e);
  }

  const status = (await waitForSignatures([signature], 25_000)).get(signature);
  if (status === "failed") {
    throw new ApiError(400, "bet_failed", "The transfer failed on chain. No USDC left your wallet.");
  }
  if (status !== "confirmed") return json({ status: "pending", signature });
  const result = await recordBetFromChain(signature);
  return json({ ...result, signature });
}

async function handleBetConfirm(req: Request) {
  const body = await readJson(req);
  const signature = body.signature;
  if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) {
    throw new ApiError(400, "bad_signature", "That transaction signature doesn't look right.");
  }
  const result = await recordBetFromChain(signature);
  return json({ ...result, signature });
}

type Deposit = { wallet: string; amount: number; raceId: number | null; horseIndex: number };

type ParsedIx = {
  program?: string;
  parsed?:
    | string
    | {
        type?: string;
        info?: {
          source?: string;
          destination?: string;
          mint?: string;
          authority?: string;
          multisigAuthority?: string;
          amount?: string;
          tokenAmount?: { amount?: string };
        };
      };
};
type ParsedTx = { transaction?: { message?: { instructions?: unknown[] } } } | null;

/** Reads a confirmed transaction and extracts a Derby USDC transfer into the vault. */
function parseDeposit(ptx: ParsedTx, mint: PublicKey, vaultAta: PublicKey, vaultPk: PublicKey): Deposit | null {
  const mintStr = mint.toBase58();
  const ataStr = vaultAta.toBase58();
  const vaultStr = vaultPk.toBase58();
  let wallet: string | null = null;
  let amount = 0;
  let memoText: string | null = null;

  for (const raw of ptx?.transaction?.message?.instructions ?? []) {
    const ix = raw as ParsedIx;
    if (ix?.program === "spl-memo" && typeof ix.parsed === "string") memoText = ix.parsed;
    if (ix?.program !== "spl-token" || !ix.parsed || typeof ix.parsed === "string") continue;
    const { type, info } = ix.parsed;
    if (!info) continue;
    if (type !== "transferChecked" && type !== "transfer") continue;
    if (info?.destination !== ataStr || info?.source === ataStr) continue;
    if (type === "transferChecked" && info.mint !== mintStr) continue;
    const authority: string | undefined = info.authority ?? info.multisigAuthority;
    if (!authority || authority === vaultStr) continue;
    if (wallet && wallet !== authority) continue; // one depositor per transaction
    wallet = authority;
    amount += Number(type === "transferChecked" ? info.tokenAmount?.amount : info.amount) || 0;
  }
  if (!wallet || amount <= 0) return null;

  const match = memoText ? BET_MEMO.exec(memoText.trim()) : null;
  return {
    wallet,
    amount,
    raceId: match ? Number(match[1]) : null,
    horseIndex: match ? Number(match[2]) : -1,
  };
}

type RecordResult =
  | { status: "pending" | "failed" | "ignored" }
  | { status: string; reason: string | null; raceId: number | null; horseIndex: number; amount: number };

/** Single source of truth: every bet is recorded from the chain, never from the client. */
async function recordBetFromChain(signature: string): Promise<RecordResult> {
  const { vault, mint, vaultAta } = await bank();
  const ptx = await connection.getParsedTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (!ptx) return { status: "pending" };
  if (ptx.meta?.err) return { status: "failed" };
  const deposit = parseDeposit(ptx, mint, vaultAta, vault.publicKey);
  if (!deposit) return { status: "ignored" };

  const blockTime = new Date((ptx.blockTime ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const { data, error } = await supabase.rpc("derby_record_bet", {
    p_signature: signature,
    p_race_id: deposit.raceId,
    p_wallet: deposit.wallet,
    p_horse_index: deposit.horseIndex,
    p_amount: deposit.amount,
    p_block_time: blockTime,
    p_min: MIN_BET,
    p_max: MAX_BET,
  });
  if (error) throw error;
  const r = data as { status: string; reason: string | null };
  return { status: r.status, reason: r.reason, raceId: deposit.raceId, horseIndex: deposit.horseIndex, amount: deposit.amount };
}

// ---------- Background work + public read models (sibling modules) ----------
const { bettingWork } = makeBackground({
  supabase,
  connection,
  bank,
  bettingConfigured,
  ensureVaultSol,
  prepareVaultTx,
  waitForSignatures,
  recordBetFromChain,
  memoIx,
  fmtUsdc,
  decimals: USDC_DECIMALS,
  payoutFloorLamports: PAYOUT_FLOOR_SOL,
  settleDelayMs: SETTLE_DELAY_MS,
  payoutBatch: PAYOUT_BATCH,
  maxPayoutAttempts: MAX_PAYOUT_ATTEMPTS,
});

const { poolsFor, bettingPublicInfo, handleConfig, handleStats, handleLeaderboard, handleMe } = makeReadModels({
  supabase,
  json,
  vaultKeypair,
  mintFor,
  tokenBalance,
  parseWallet,
  utcDay: () => utcDay(),
  nextUtcMidnight,
  cluster: CLUSTER,
  decimals: USDC_DECIMALS,
  minBet: MIN_BET,
  maxBet: MAX_BET,
  faucetAmount: FAUCET_AMOUNT,
  betCutoffMs: BET_CUTOFF_MS,
  horseCount: HORSE_COUNT,
  cacheMs: CACHE_MS,
});

// ---------- Handlers ----------
async function handleState() {
  const now = Date.now();
  if (now - lastLazyAdvance > LAZY_ADVANCE_MS) {
    lastLazyAdvance = now;
    try {
      await advance(now);
    } catch (e) {
      console.error("lazy advance failed", e);
    }
  }

  const currentId = Math.floor(now / CYCLE_MS);
  const t = slotTimes(currentId);
  const { data: rows } = await supabase
    .from("derby_races")
    .select(RACE_COLS)
    .in("id", [currentId, currentId - 1]);
  const races = (rows ?? []) as RaceRow[];
  const current = races.find((r) => r.id === currentId) ?? null;
  const previous = races.find((r) => r.id === currentId - 1) ?? null;

  // The race on screen: the previous one if it is still being judged, else the current one.
  const live = previous?.status === "racing" ? previous : current?.status === "racing" ? current : null;
  let samples: unknown[] = [];
  let livePrices: PriceMap | null = null;
  if (live) {
    const { data } = await supabase
      .from("derby_price_samples")
      .select("slot, sampled_at, prices")
      .eq("race_id", live.id)
      .order("slot", { ascending: true });
    samples = data ?? [];
    try {
      livePrices = await getPrices(live.horses.map((h) => h.address));
    } catch (e) {
      console.error("live prices failed", e);
    }
  }

  const pools = await poolsFor(races.map((r) => r.id)).catch(() => ({}));

  return json({
    serverNow: now,
    config: { bettingMs: BETTING_MS, raceMs: RACE_MS, cycleMs: CYCLE_MS, sampleMs: SAMPLE_MS },
    betting: { enabled: bettingConfigured() },
    pools,
    clock: {
      raceId: currentId,
      opensAt: new Date(t.opens).toISOString(),
      startsAt: new Date(t.starts).toISOString(),
      endsAt: new Date(t.ends).toISOString(),
    },
    current,
    previous,
    liveRaceId: live?.id ?? null,
    samples,
    livePrices,
  }, 200, { "Cache-Control": "no-store" });
}

/** Live CoinGecko check: shows CoinGecko's own error text, never the key. */
async function handleHealth() {
  try {
    const horses = await getHorses();
    return json(
      { coingecko: { ok: horses.length >= MIN_HORSES, base: CG_BASE, horses: horses.map((h) => h.symbol) } },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch (e) {
    return json(
      {
        coingecko: {
          ok: false,
          base: CG_BASE,
          status: e instanceof CoinGeckoError ? e.status : 0,
          error: (e as Error).message,
          last: cgLastError,
        },
      },
      503,
      { "Cache-Control": "no-store" },
    );
  }
}

async function handleRaces(url: URL) {
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 30) || 30, 1), 100);
  const { data, error } = await supabase
    .from("derby_races")
    .select(RACE_COLS)
    .in("status", ["finished", "cancelled"])
    .order("id", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return json({ races: data ?? [] }, 200, { "Cache-Control": "public, max-age=5" });
}

async function handleRace(id: number) {
  const { data: race } = await supabase.from("derby_races").select(RACE_COLS).eq("id", id).maybeSingle();
  if (!race) return json({ error: "Race not found" }, 404);
  const [{ data: samples }, { data: bets }, { data: payouts }, pools, vault] = await Promise.all([
    supabase
      .from("derby_price_samples")
      .select("slot, sampled_at, prices")
      .eq("race_id", id)
      .order("slot", { ascending: true }),
    supabase
      .from("derby_bets")
      .select("signature, race_id, wallet, horse_index, amount, status, payout, reject_reason, block_time")
      .eq("race_id", id)
      .order("id", { ascending: true })
      .limit(500),
    supabase
      .from("derby_payouts")
      .select("id, race_id, wallet, amount, kind, status, signature, sent_at, created_at")
      .eq("race_id", id)
      .order("id", { ascending: true })
      .limit(500),
    poolsFor([id]),
    bettingPublicInfo().catch(() => null),
  ]);
  return json({
    race,
    samples: samples ?? [],
    proof: { bets: bets ?? [], payouts: payouts ?? [], pool: pools[id] ?? null, vault },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    // Path arrives as /chart-derby/api/<route>; accept /chart-derby/<route> too.
    const route = url.pathname.replace(/^\/?chart-derby/, "").replace(/^\/api(?=\/|$)/, "") || "/";

    if (route === "/tick") {
      if (!(await isTickAuthorized(req))) return json({ error: "Unauthorized" }, 401);
      const log = await advance();
      // Settlement and payouts can take a while; finish them after replying to the scheduler.
      const work = bettingWork([]).catch((e) => console.error("betting work failed", e));
      if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
      else await work;
      return json({ ok: true, log });
    }

    if (req.method === "POST") {
      if (route === "/faucet") return await handleFaucet(req);
      if (route === "/bets/build") return await handleBetBuild(req);
      if (route === "/bets/submit") return await handleBetSubmit(req);
      if (route === "/bets/confirm") return await handleBetConfirm(req);
      return json({ error: "Not found" }, 404);
    }

    if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
    if (route === "/health") return await handleHealth();
    if (route === "/state") return await handleState();
    if (route === "/races") return await handleRaces(url);
    if (route === "/config") return await handleConfig();
    if (route === "/stats") return await handleStats();
    if (route === "/leaderboard") return await handleLeaderboard(url);
    if (route === "/me") return await handleMe(url);
    const m = route.match(/^\/races\/(\d+)$/);
    if (m) return await handleRace(Number(m[1]));

    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message, code: error.code, ...error.extra }, error.status);
    }
    console.error(error);
    return json({ error: "Something went wrong on our side. Please try again.", code: "server_error" }, 500);
  }
});

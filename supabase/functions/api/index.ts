/**
 * Chart Derby API (Supabase Edge Function "api")
 *
 * Routes (public URL: <SUPABASE_URL>/functions/v1/api/...):
 *   GET  /api/state        current race, previous race, samples, live prices (public)
 *   GET  /api/races        past races with winners (public)
 *   GET  /api/races/:id    one race with its price samples (public)
 *   POST /api/tick         advance any due race (protected)
 *       - outside cron: header `x-tick-secret: <TICK_SECRET>`
 *       - internal pg_cron: header `x-cron-secret` (verified against Supabase Vault)
 *
 * CoinGecko is only ever called from here, with COINGECKO_API_KEY from secrets.
 */
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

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

// ---------- CoinGecko ----------
const CG_BASE = "https://pro-api.coingecko.com/api/v3";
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
};

const RACE_COLS =
  "id, opens_at, starts_at, ends_at, status, horses, start_prices, end_prices, results, winner_address, winner_change, cancel_reason";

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

async function cgFetch(path: string) {
  const key = Deno.env.get("COINGECKO_API_KEY");
  if (!key) throw new Error("COINGECKO_API_KEY is not configured");
  const res = await fetch(`${CG_BASE}${path}`, {
    headers: { accept: "application/json", "x-cg-pro-api-key": key },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  return await res.json();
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

/** Top trending Solana pools -> 5 unique base tokens, no stables, no SOL. */
async function getHorses(): Promise<Horse[]> {
  return cached<Horse[]>("horses:solana", async () => {
    const body = await cgFetch("/onchain/networks/solana/trending_pools?include=base_token&page=1");
    const tokens = new Map<string, Record<string, unknown>>();
    for (const inc of body?.included ?? []) {
      if (inc?.type === "token") tokens.set(inc.id, inc.attributes ?? {});
    }
    const horses: Horse[] = [];
    const seen = new Set<string>();
    for (const pool of body?.data ?? []) {
      const tokenId: string | undefined = pool?.relationships?.base_token?.data?.id;
      if (!tokenId) continue;
      const attrs = tokens.get(tokenId) ?? {};
      const address = String(attrs.address ?? tokenId.replace(/^solana_/, ""));
      const symbol = String(attrs.symbol ?? "").trim();
      if (!address || seen.has(address) || isExcluded(address, symbol)) continue;
      seen.add(address);
      horses.push({
        address,
        symbol: symbol || address.slice(0, 4),
        name: String(attrs.name ?? symbol),
        image: cleanImage(attrs.image_url),
      });
      if (horses.length === HORSE_COUNT) break;
    }
    return horses;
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
    if (now >= t.starts) await insertCancelled("Could not load trending tokens");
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

  return json({
    serverNow: now,
    config: { bettingMs: BETTING_MS, raceMs: RACE_MS, cycleMs: CYCLE_MS, sampleMs: SAMPLE_MS },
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
  const { data: samples } = await supabase
    .from("derby_price_samples")
    .select("slot, sampled_at, prices")
    .eq("race_id", id)
    .order("slot", { ascending: true });
  return json({ race, samples: samples ?? [] });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    const route = url.pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";

    if (route === "/tick") {
      if (!(await isTickAuthorized(req))) return json({ error: "Unauthorized" }, 401);
      const log = await advance();
      return json({ ok: true, log });
    }
    if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
    if (route === "/state") return await handleState();
    if (route === "/races") return await handleRaces(url);
    const m = route.match(/^\/races\/(\d+)$/);
    if (m) return await handleRace(Number(m[1]));

    return json({ error: "Not found" }, 404);
  } catch (error) {
    console.error(error);
    return json({ error: (error as Error).message ?? "Server error" }, 500);
  }
});

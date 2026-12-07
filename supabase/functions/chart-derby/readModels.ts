/**
 * Public betting read routes: pools, config, stats, leaderboard, and /me.
 * Everything here is public on-chain or aggregate data; no secrets leave the server.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import type { Keypair, PublicKey } from "npm:@solana/web3.js@1.98.2";
import { getAssociatedTokenAddressSync } from "npm:@solana/spl-token@0.4.13";

export type ReadModelsCtx = {
  supabase: SupabaseClient;
  json: (data: unknown, status?: number, extra?: Record<string, string>) => Response;
  vaultKeypair: () => Keypair | null;
  mintFor: (vault: Keypair) => Promise<PublicKey>;
  tokenBalance: (ata: PublicKey) => Promise<bigint>;
  parseWallet: (v: unknown) => PublicKey;
  utcDay: () => string;
  nextUtcMidnight: () => string;
  cluster: string;
  decimals: number;
  minBet: number;
  maxBet: number;
  faucetAmount: number;
  betCutoffMs: number;
  horseCount: number;
  cacheMs: number;
};

export type Pool = { total: number; bets: number; byHorse: number[] };

export function makeReadModels(ctx: ReadModelsCtx) {
  const { supabase, json } = ctx;

  async function poolsFor(ids: number[]): Promise<Record<number, Pool>> {
    const out: Record<number, Pool> = {};
    if (!ids.length) return out;
    const { data } = await supabase
      .from("derby_bets")
      .select("race_id, horse_index, amount")
      .in("race_id", ids)
      .neq("status", "rejected")
      .limit(5_000);
    for (const b of data ?? []) {
      const p = (out[b.race_id] ??= { total: 0, bets: 0, byHorse: Array(ctx.horseCount).fill(0) });
      const amt = Number(b.amount);
      p.total += amt;
      p.bets += 1;
      if (b.horse_index >= 0 && b.horse_index < ctx.horseCount) p.byHorse[b.horse_index] += amt;
    }
    return out;
  }

  async function bettingPublicInfo() {
    const vault = ctx.vaultKeypair();
    if (!vault) return null;
    const mint = await ctx.mintFor(vault);
    return {
      cluster: ctx.cluster,
      vault: vault.publicKey.toBase58(),
      vaultTokenAccount: getAssociatedTokenAddressSync(mint, vault.publicKey).toBase58(),
      mint: mint.toBase58(),
      decimals: ctx.decimals,
    };
  }

  async function handleConfig() {
    const info = await bettingPublicInfo();
    return json(
      {
        enabled: !!info,
        cluster: ctx.cluster,
        vault: info?.vault ?? null,
        vaultTokenAccount: info?.vaultTokenAccount ?? null,
        mint: info?.mint ?? null,
        decimals: ctx.decimals,
        minBet: ctx.minBet,
        maxBet: ctx.maxBet,
        faucetAmount: ctx.faucetAmount,
        betCutoffMs: ctx.betCutoffMs,
        rules: { feeBps: 0, ties: "split", refundWhen: ["cancelled", "no_winning_bets"] },
      },
      200,
      { "Cache-Control": "public, max-age=30" },
    );
  }

  let statsMem: { at: number; data: unknown } | null = null;
  async function handleStats() {
    if (!statsMem || Date.now() - statsMem.at > ctx.cacheMs) {
      const { data, error } = await supabase.rpc("derby_stats");
      if (error) {
        const { count } = await supabase
          .from("derby_races")
          .select("id", { count: "exact", head: true })
          .eq("status", "finished");
        statsMem = { at: Date.now(), data: { races_run: count ?? 0, total_bets: 0, total_wagered: 0, unique_players: 0 } };
      } else {
        statsMem = { at: Date.now(), data };
      }
    }
    return json(statsMem.data, 200, { "Cache-Control": "public, max-age=10" });
  }

  async function handleLeaderboard(url: URL) {
    const range = url.searchParams.get("range") === "all" ? "all" : "today";
    const since = range === "today" ? `${ctx.utcDay()}T00:00:00.000Z` : null;
    const { data, error } = await supabase.rpc("derby_leaderboard", { p_since: since, p_limit: 50 });
    if (error) throw error;
    const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      wallet: String(r.wallet),
      bets: Number(r.bets),
      wins: Number(r.wins),
      wagered: Number(r.wagered),
      returned: Number(r.returned),
      net: Number(r.net),
    }));
    return json({ range, rows }, 200, { "Cache-Control": "public, max-age=10" });
  }

  async function handleMe(url: URL) {
    const owner = ctx.parseWallet(url.searchParams.get("wallet"));
    const wallet = owner.toBase58();
    const vault = ctx.vaultKeypair();
    const [{ data: claim }, { data: bets }, { data: payouts }, balance] = await Promise.all([
      supabase.from("derby_faucet_claims").select("signature").eq("wallet", wallet).eq("day", ctx.utcDay()).maybeSingle(),
      supabase
        .from("derby_bets")
        .select("signature, race_id, horse_index, amount, status, reject_reason, payout, block_time")
        .eq("wallet", wallet)
        .order("id", { ascending: false })
        .limit(30),
      supabase
        .from("derby_payouts")
        .select("id, race_id, amount, kind, status, signature, sent_at, created_at")
        .eq("wallet", wallet)
        .order("id", { ascending: false })
        .limit(30),
      vault
        ? ctx.mintFor(vault).then((m) => ctx.tokenBalance(getAssociatedTokenAddressSync(m, owner)))
        : Promise.resolve(0n),
    ]);
    return json(
      {
        wallet,
        balance: Number(balance),
        faucet: { claimedToday: !!claim, nextAt: ctx.nextUtcMidnight() },
        bets: bets ?? [],
        payouts: payouts ?? [],
      },
      200,
      { "Cache-Control": "no-store" },
    );
  }

  return { poolsFor, bettingPublicInfo, handleConfig, handleStats, handleLeaderboard, handleMe };
}

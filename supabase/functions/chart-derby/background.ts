/**
 * Background betting work, run after every scheduler tick:
 *   1. scan the vault token account for deposits (catches bets from closed tabs)
 *   2. settle finished/cancelled races exactly once (pro rata, ties split, refunds)
 *   3. send pending payouts and refunds from the vault, never twice
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  type Connection,
  type Keypair,
  PublicKey,
  SendTransactionError,
  Transaction,
  type TransactionInstruction,
} from "npm:@solana/web3.js@1.98.2";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "npm:@solana/spl-token@0.4.13";

type Bank = { vault: Keypair; mint: PublicKey; vaultAta: PublicKey };
type Prepared = { raw: Uint8Array; signature: string; blockhash: string; lastValidBlockHeight: number };

export type BackgroundCtx = {
  supabase: SupabaseClient;
  connection: Connection;
  bank: () => Promise<Bank>;
  bettingConfigured: () => boolean;
  ensureVaultSol: (vault: Keypair, log?: string[]) => Promise<number>;
  prepareVaultTx: (tx: Transaction, vault: Keypair) => Promise<Prepared>;
  waitForSignatures: (sigs: string[], timeoutMs: number) => Promise<Map<string, "confirmed" | "failed" | "unknown">>;
  recordBetFromChain: (signature: string) => Promise<{ status: string }>;
  memoIx: (text: string, signer: PublicKey) => TransactionInstruction;
  fmtUsdc: (base: number | bigint) => string;
  decimals: number;
  payoutFloorLamports: number;
  settleDelayMs: number;
  payoutBatch: number;
  maxPayoutAttempts: number;
};

type PayoutRow = {
  id: number;
  payout_key: string;
  wallet: string;
  amount: number;
  kind: string;
  status: string;
  signature: string | null;
  last_valid_block_height: number | null;
  attempts: number;
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function makeBackground(ctx: BackgroundCtx) {
  const { supabase, connection } = ctx;

  async function scanVaultDeposits(log: string[]) {
    const { vaultAta } = await ctx.bank();
    const { data: cursorRow } = await supabase
      .from("derby_api_cache")
      .select("data")
      .eq("key", "vault:scan")
      .maybeSingle();
    const until = (cursorRow?.data as { sig?: string } | null)?.sig;

    // Newest first, up to 5 pages.
    const sigs: { signature: string; err: unknown }[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page++) {
      const batch = await connection.getSignaturesForAddress(vaultAta, { until, before, limit: 100 }, "confirmed");
      sigs.push(...batch);
      if (batch.length < 100) break;
      before = batch[batch.length - 1].signature;
    }
    if (!sigs.length) return;

    const list = sigs.map((s) => s.signature);
    const [{ data: knownBets }, { data: knownPayouts }] = await Promise.all([
      supabase.from("derby_bets").select("signature").in("signature", list),
      supabase.from("derby_payouts").select("signature").in("signature", list),
    ]);
    const known = new Set([...(knownBets ?? []), ...(knownPayouts ?? [])].map((r) => r.signature));

    for (const s of [...sigs].reverse()) {
      if (s.err || known.has(s.signature)) continue;
      const r = await ctx.recordBetFromChain(s.signature);
      if (r.status === "pending") return; // keep the cursor; retry next tick
      if (r.status === "accepted" || r.status === "rejected") {
        log.push(`deposit ${s.signature.slice(0, 8)}: ${r.status}`);
      }
    }
    await supabase
      .from("derby_api_cache")
      .upsert({ key: "vault:scan", data: { sig: sigs[0].signature }, fetched_at: new Date().toISOString() });
  }

  async function settleDueRaces(log: string[]) {
    const { data } = await supabase
      .from("derby_races")
      .select("id, status, starts_at")
      .in("status", ["finished", "cancelled"])
      .is("bets_settled_at", null)
      .order("id", { ascending: true })
      .limit(10);
    for (const r of data ?? []) {
      if (Date.parse(r.starts_at) > Date.now() - ctx.settleDelayMs) continue;
      const { data: res, error } = await supabase.rpc("derby_settle_bets", { p_race_id: r.id });
      if (error) {
        log.push(`race ${r.id}: settle failed (${error.message})`);
        continue;
      }
      const s = res as { settled: boolean; total_pool?: number; refund?: boolean; payouts?: number };
      if (s.settled) {
        log.push(
          `race ${r.id}: settled, pool ${ctx.fmtUsdc(s.total_pool ?? 0)}, ${s.refund ? "refund" : "pro rata"}, ${s.payouts ?? 0} payouts`,
        );
      }
    }
  }

  async function markPayoutSent(id: number, signature: string) {
    const now = new Date().toISOString();
    await supabase
      .from("derby_payouts")
      .update({ status: "sent", signature, sent_at: now, updated_at: now, last_error: null })
      .eq("id", id);
  }

  async function requeuePayout(p: Pick<PayoutRow, "id" | "attempts">, error: string) {
    await supabase
      .from("derby_payouts")
      .update({
        status: p.attempts >= ctx.maxPayoutAttempts ? "failed" : "pending",
        signature: null,
        last_error: error.slice(0, 300),
        updated_at: new Date().toISOString(),
      })
      .eq("id", p.id);
  }

  /** Payouts whose confirmation we never saw: decide from the chain, never pay twice. */
  async function recoverStuckPayouts(log: string[]) {
    const stale = new Date(Date.now() - 45_000).toISOString();
    const { data } = await supabase
      .from("derby_payouts")
      .select("id, signature, last_valid_block_height, attempts")
      .eq("status", "sending")
      .lt("updated_at", stale)
      .limit(20);
    const stuck = (data ?? []) as PayoutRow[];
    if (!stuck.length) return;

    const withSig = stuck.filter((p) => p.signature);
    const statuses = withSig.length
      ? (await connection.getSignatureStatuses(withSig.map((p) => p.signature!), { searchTransactionHistory: true })).value
      : [];
    const height = await connection.getBlockHeight("confirmed");

    for (const p of stuck) {
      if (!p.signature) {
        await requeuePayout(p, "worker stopped before sending");
        continue;
      }
      const st = statuses[withSig.indexOf(p)];
      if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        await markPayoutSent(p.id, p.signature);
        log.push(`payout ${p.id}: confirmed late`);
      } else if (st?.err) {
        await requeuePayout(p, `on-chain error ${JSON.stringify(st.err)}`);
      } else if (p.last_valid_block_height && height > p.last_valid_block_height) {
        // The old transaction expired without landing, so a fresh one is safe.
        await requeuePayout(p, "expired before landing");
      }
    }
  }

  async function processPayouts(log: string[]) {
    const { vault, mint, vaultAta } = await ctx.bank();
    await recoverStuckPayouts(log);

    const { data, error } = await supabase.rpc("derby_claim_payouts", { p_limit: ctx.payoutBatch });
    if (error) throw error;
    const batch = (data ?? []) as PayoutRow[];
    const sent: { p: PayoutRow; signature: string }[] = [];

    for (const p of batch) {
      let prepared: Prepared | null = null;
      try {
        const owner = new PublicKey(p.wallet);
        const ata = getAssociatedTokenAddressSync(mint, owner, true);
        const tx = new Transaction().add(
          createAssociatedTokenAccountIdempotentInstruction(vault.publicKey, ata, owner, mint),
          createTransferCheckedInstruction(vaultAta, mint, ata, vault.publicKey, BigInt(p.amount), ctx.decimals),
          ctx.memoIx(`derby:payout:${p.payout_key}`, vault.publicKey),
        );
        prepared = await ctx.prepareVaultTx(tx, vault);
        // Store the signature BEFORE sending, so a crash can never cause a double payout.
        await supabase
          .from("derby_payouts")
          .update({
            signature: prepared.signature,
            last_valid_block_height: prepared.lastValidBlockHeight,
            updated_at: new Date().toISOString(),
          })
          .eq("id", p.id)
          .eq("status", "sending");
        await connection.sendRawTransaction(prepared.raw, { skipPreflight: false, maxRetries: 5 });
        sent.push({ p, signature: prepared.signature });
      } catch (e) {
        if (!prepared || e instanceof SendTransactionError) {
          // Rejected before it reached the chain: safe to retry later.
          await requeuePayout(p, errMsg(e));
          log.push(`payout ${p.id}: not sent (${errMsg(e).slice(0, 120)})`);
        }
        // Otherwise leave it as "sending"; recovery decides from the chain.
      }
    }

    if (!sent.length) return;
    const results = await ctx.waitForSignatures(sent.map((s) => s.signature), 30_000);
    for (const { p, signature } of sent) {
      const st = results.get(signature);
      if (st === "confirmed") {
        await markPayoutSent(p.id, signature);
        log.push(`payout ${p.id}: ${p.kind} ${ctx.fmtUsdc(p.amount)} to ${p.wallet.slice(0, 4)}`);
      } else if (st === "failed") {
        await requeuePayout(p, "transaction failed on chain");
      }
    }
  }

  let busy = false;
  async function bettingWork(log: string[]) {
    if (!ctx.bettingConfigured() || busy) return log;
    busy = true;
    try {
      const { vault } = await ctx.bank();
      const sol = await ctx.ensureVaultSol(vault, log);
      try {
        await scanVaultDeposits(log);
      } catch (e) {
        log.push(`deposit scan failed (${errMsg(e)})`);
      }
      await settleDueRaces(log);
      if (sol < ctx.payoutFloorLamports) log.push("payouts paused: vault is out of SOL for fees");
      else await processPayouts(log);
    } finally {
      busy = false;
      if (log.length) console.log(log.join("\n"));
    }
    return log;
  }

  return { bettingWork };
}

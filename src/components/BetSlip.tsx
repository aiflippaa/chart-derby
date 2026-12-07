import { useMemo, useState } from 'react';
import { Buffer } from 'buffer';
import { Transaction } from '@solana/web3.js';
import { useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { Droplets, Loader2, Ticket } from 'lucide-react';
import TokenAvatar from './TokenAvatar';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { formatCountdown } from '@/lib/raceMath';
import {
  buildBet,
  claimFaucet,
  confirmBet,
  explorerTx,
  formatUsdc,
  submitBet,
  USDC_UNIT,
  type BetResult,
  type Me,
  type Pool,
  type Race,
} from '@/lib/derbyApi';

type Props = {
  race: Race;
  pool: Pool | undefined;
  closesInMs: number;
  enabled: boolean;
  me: Me | null;
  onChange: () => void;
};

const QUICK = [5, 10, 25, 50];
const MAX_PER_RACE = 100;

const REJECT_COPY: Record<string, string> = {
  betting_closed: 'It landed after the gate closed, so it is being refunded.',
  over_limit: 'It went over the 100 USDC per-race limit, so it is being refunded.',
  race_cancelled: 'The race was scratched, so it is being refunded.',
};

/** Pick a horse, set a stake, sign once in the wallet. The house pays the fee. */
const BetSlip = ({ race, pool, closesInMs, enabled, me, onChange }: Props) => {
  const { publicKey, signTransaction } = useWallet();
  const { setVisible } = useWalletModal();
  const { toast } = useToast();
  const [lane, setLane] = useState<number | null>(null);
  const [amount, setAmount] = useState('10');
  const [busy, setBusy] = useState<'bet' | 'faucet' | null>(null);

  const stake = Number(amount);
  const stakeBase = Number.isFinite(stake) ? Math.round(stake * USDC_UNIT) : 0;
  const total = pool?.total ?? 0;
  const myRaceBets = useMemo(
    () => (me?.bets ?? []).filter((b) => b.race_id === race.id && b.status !== 'rejected'),
    [me, race.id],
  );
  const myRaceTotal = myRaceBets.reduce((s, b) => s + b.amount, 0);
  const closed = closesInMs <= 3_000;

  /** Payout multiple if this horse wins, counting the player's own stake. */
  const multiple = (i: number) => {
    const onHorse = (pool?.byHorse[i] ?? 0) + stakeBase;
    if (stakeBase <= 0 || onHorse <= 0) return null;
    return (total + stakeBase) / onHorse;
  };

  const balance = me?.balance ?? 0;
  const validStake = stake >= 1 && stake <= MAX_PER_RACE && stakeBase + myRaceTotal <= MAX_PER_RACE * USDC_UNIT;
  const canBet = enabled && !!publicKey && lane !== null && validStake && stakeBase <= balance && !closed && !busy;

  const fail = (title: string, e: unknown) =>
    toast({ title, description: e instanceof Error ? e.message : 'Please try again.', variant: 'destructive' });

  const onFaucet = async () => {
    if (!publicKey) return setVisible(true);
    setBusy('faucet');
    try {
      await claimFaucet(publicKey.toBase58());
      toast({ title: '100 Derby USDC on the way', description: 'Test tokens for devnet. They have no real value.' });
      onChange();
    } catch (e) {
      fail('Faucet unavailable', e);
    } finally {
      setBusy(null);
    }
  };

  const settleResult = async (res: BetResult): Promise<BetResult> => {
    let r = res;
    for (let i = 0; r.status === 'pending' && i < 6; i++) {
      await new Promise((ok) => setTimeout(ok, 2_500));
      r = await confirmBet(res.signature).catch(() => r);
    }
    return r;
  };

  const onBet = async () => {
    if (!publicKey || !signTransaction || lane === null) return;
    setBusy('bet');
    try {
      const { transaction } = await buildBet({
        wallet: publicKey.toBase58(),
        raceId: race.id,
        horseIndex: lane,
        amount: stake,
      });
      const signed = await signTransaction(Transaction.from(Buffer.from(transaction, 'base64')));
      const raw = signed.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
      const res = await settleResult(await submitBet(raw));
      const horse = race.horses[lane];
      if (res.status === 'accepted') {
        toast({
          title: `Ticket placed: ${formatUsdc(stakeBase)} on $${horse.symbol}`,
          description: 'Recorded on Solana. Winnings pay out automatically after the race.',
        });
      } else if (res.status === 'rejected') {
        toast({
          title: 'Bet refunded',
          description: REJECT_COPY[res.reason ?? ''] ?? 'That bet could not be accepted, so it is being refunded.',
          variant: 'destructive',
        });
      } else {
        toast({
          title: 'Bet sent, still confirming',
          description: 'It will show up in your tickets in a moment. If it misses the gate it is refunded.',
        });
      }
      onChange();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/reject|cancel|declin/i.test(msg)) toast({ title: 'Bet cancelled in wallet' });
      else fail('Bet not placed', e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="ticket overflow-hidden" aria-labelledby="betslip-title">
      <div className="flex items-center justify-between gap-3 border-b-2 border-ink bg-gold px-4 py-3">
        <h2 id="betslip-title" className="flex items-center gap-2 text-xl font-extrabold text-gold-foreground">
          <Ticket className="h-5 w-5" strokeWidth={2.5} /> Bet slip
        </h2>
        <span className="font-mono-num text-sm font-medium text-gold-foreground">
          Pool {formatUsdc(total)} USDC
        </span>
      </div>

      {!enabled ? (
        <p className="p-4 text-sm text-muted-foreground">
          Betting is offline right now. The race still runs and results stay official.
        </p>
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-bold uppercase tracking-widest text-muted-foreground">Pick your horse</legend>
            {race.horses.map((horse, i) => {
              const m = multiple(i);
              const selected = lane === i;
              return (
                <button
                  key={horse.address}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setLane(i)}
                  className={cn(
                    'flex min-h-[56px] items-center gap-3 rounded-xl border-2 border-ink px-3 text-left transition-transform duration-150 active:translate-y-px',
                    selected ? 'bg-ink text-card shadow-pop-sm' : 'bg-card text-ink',
                  )}
                >
                  <TokenAvatar horse={horse} lane={i} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display text-base font-extrabold">${horse.symbol}</span>
                    <span className={cn('block text-xs', selected ? 'text-card/70' : 'text-muted-foreground')}>
                      {formatUsdc(pool?.byHorse[i] ?? 0)} USDC backed
                    </span>
                  </span>
                  <span className="font-mono-num text-sm font-medium">{m ? `${m.toFixed(2)}x` : '—'}</span>
                </button>
              );
            })}
          </fieldset>

          <div className="flex flex-col gap-2">
            <label htmlFor="stake" className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
              Stake (Derby USDC)
            </label>
            <div className="flex gap-2">
              <input
                id="stake"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border-2 border-ink bg-card px-3 text-lg text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <div className="grid grid-cols-4 gap-2">
              {QUICK.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setAmount(String(q))}
                  className={cn(
                    'min-h-[44px] rounded-full border-2 border-ink text-sm font-bold',
                    stake === q ? 'bg-primary text-primary-foreground' : 'bg-card text-ink',
                  )}
                >
                  {q}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              1 to 100 per race{myRaceTotal > 0 ? `, ${formatUsdc(myRaceTotal)} already on this race` : ''}. No fee.
              Winners split the whole pool pro rata.
            </p>
          </div>

          {publicKey ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border-2 border-dashed border-ink/40 px-3 py-2">
              <span className="text-sm">
                Balance <span className="font-mono-num font-medium">{formatUsdc(balance)}</span> USDC
              </span>
              <button
                type="button"
                onClick={onFaucet}
                disabled={!!busy || me?.faucet.claimedToday}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border-2 border-ink bg-card px-3 text-sm font-bold text-ink disabled:opacity-50"
              >
                {busy === 'faucet' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Droplets className="h-4 w-4" />}
                {me?.faucet.claimedToday ? 'Claimed today' : 'Get 100 free'}
              </button>
            </div>
          ) : null}

          {publicKey ? (
            <button
              type="button"
              onClick={onBet}
              disabled={!canBet}
              className="ticket flex min-h-[56px] items-center justify-center gap-2 bg-primary px-5 font-display text-lg font-extrabold text-primary-foreground transition-transform duration-150 active:translate-x-px active:translate-y-px active:shadow-pop-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'bet' && <Loader2 className="h-5 w-5 animate-spin" />}
              {closed
                ? 'Betting closed'
                : lane === null
                  ? 'Pick a horse'
                  : stakeBase > balance
                    ? 'Not enough Derby USDC'
                    : `Bet ${formatUsdc(stakeBase)} on $${race.horses[lane].symbol} · ${formatCountdown(closesInMs)}`}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setVisible(true)}
              className="ticket flex min-h-[56px] items-center justify-center bg-ink px-5 font-display text-lg font-extrabold text-card"
            >
              Connect Solflare to bet
            </button>
          )}

          {myRaceBets.length > 0 && (
            <ul className="flex flex-col gap-1.5 border-t-2 border-dashed border-ink/30 pt-3">
              {myRaceBets.map((b) => (
                <li key={b.signature} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    <span className="font-mono-num font-medium">{formatUsdc(b.amount)}</span> on{' '}
                    <span className="font-bold">${race.horses[b.horse_index]?.symbol ?? '?'}</span>
                  </span>
                  <a
                    href={explorerTx(b.signature)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-bold underline decoration-2 underline-offset-4"
                  >
                    On chain
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};

export default BetSlip;

import { useEffect, useState } from 'react';
import { Check, Copy, Share2 } from 'lucide-react';
import Confetti from './Confetti';
import TokenAvatar from './TokenAvatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { fetchRace, formatUsdc, type Bet, type Race } from '@/lib/derbyApi';
import { formatPct } from '@/lib/raceMath';

type Props = { bet: Bet | null; onClose: () => void };

/** Win card: the token, its final %, stake and payout, with native share or copy. */
const ShareWinDialog = ({ bet, onClose }: Props) => {
  const [race, setRace] = useState<Race | null>(null);
  const [copied, setCopied] = useState(false);
  const signature = bet?.signature;

  useEffect(() => {
    setRace(null);
    setCopied(false);
    if (!bet || bet.race_id === null) return;
    let cancelled = false;
    fetchRace(bet.race_id)
      .then((r) => !cancelled && setRace(r.race))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const horse = bet && race ? race.horses[bet.horse_index] : undefined;
  const change = horse ? (race?.results?.find((r) => r.address === horse.address)?.change ?? null) : null;
  const profit = bet ? bet.payout - bet.amount : 0;
  const text = bet
    ? `I backed ${horse ? `$${horse.symbol}` : 'the winner'} in Chart Derby race #${bet.race_id} and won ${formatUsdc(profit)} Derby USDC (devnet test tokens).`
    : '';
  const url = typeof window !== 'undefined' ? window.location.origin : '';

  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Chart Derby', text, url });
        return;
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      setCopied(true);
    } catch {
      // share sheet dismissed, nothing to do
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      setCopied(true);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <Dialog open={!!bet} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[calc(100vw-2rem)] gap-4 rounded-[1.25rem] border-2 border-ink bg-background p-4 sm:max-w-md">
        <DialogTitle className="text-2xl font-extrabold">You called it</DialogTitle>
        <DialogDescription className="sr-only">Your winning ticket, ready to share.</DialogDescription>

        {bet && (
          <div className="ticket relative overflow-hidden bg-gold p-5">
            <Confetti className="left-14 top-24" count={26} />
            <p className="relative text-xs font-bold uppercase tracking-widest text-gold-foreground/80">
              Chart Derby · Race #{bet.race_id}
            </p>
            <div className="relative mt-3 flex items-center gap-4">
              {horse ? (
                <TokenAvatar horse={horse} lane={bet.horse_index} size={72} className="shrink-0" />
              ) : (
                <Skeleton className="h-[72px] w-[72px] shrink-0 rounded-full bg-gold-foreground/15" />
              )}
              <div className="min-w-0">
                <h3 className="truncate text-3xl font-extrabold leading-[1.05] text-gold-foreground">
                  {horse ? `$${horse.symbol}` : 'Loading…'}
                </h3>
                <p className="font-mono-num whitespace-nowrap text-3xl leading-tight text-gold-foreground">
                  {formatPct(change)}
                </p>
              </div>
            </div>
            <dl className="relative mt-4 grid grid-cols-3 gap-2 border-t-2 border-dashed border-ink/30 pt-3">
              {[
                { label: 'Staked', value: formatUsdc(bet.amount) },
                { label: 'Paid out', value: formatUsdc(bet.payout) },
                { label: 'Profit', value: `+${formatUsdc(profit)}` },
              ].map((s) => (
                <div key={s.label} className="min-w-0">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-gold-foreground/70">{s.label}</dt>
                  <dd className="font-mono-num truncate text-base font-medium text-gold-foreground">{s.value}</dd>
                </div>
              ))}
            </dl>
            <p className="relative mt-3 text-[11px] text-gold-foreground/70">Test USDC on Solana devnet. No real value.</p>
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={share}
            className="ticket flex min-h-[52px] flex-1 items-center justify-center gap-2 bg-primary text-base font-extrabold text-primary-foreground transition-transform duration-150 active:translate-x-px active:translate-y-px active:shadow-pop-sm"
          >
            <Share2 className="h-5 w-5" strokeWidth={2.5} /> Share
          </button>
          <button
            type="button"
            onClick={copy}
            aria-label="Copy share text"
            className="ticket flex min-h-[52px] min-w-[52px] items-center justify-center gap-2 bg-card px-4 text-sm font-bold transition-transform duration-150 active:translate-x-px active:translate-y-px active:shadow-pop-sm"
          >
            {copied ? <Check className="h-5 w-5" strokeWidth={2.5} /> : <Copy className="h-5 w-5" strokeWidth={2.5} />}
            {copied && 'Copied'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default ShareWinDialog;

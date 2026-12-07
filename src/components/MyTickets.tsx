import { Link } from 'react-router-dom';
import { Share2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { explorerTx, formatUsdc, type Bet, type Me, type Payout } from '@/lib/derbyApi';

const STATUS: Record<Bet['status'], { label: string; className: string }> = {
  accepted: { label: 'Running', className: 'bg-gold text-gold-foreground' },
  won: { label: 'Won', className: 'bg-up text-card' },
  lost: { label: 'Lost', className: 'bg-muted text-ink' },
  refunded: { label: 'Refunded', className: 'bg-card text-ink' },
  rejected: { label: 'Refunded', className: 'bg-card text-ink' },
};

function payoutFor(bet: Bet, payouts: Payout[]) {
  if (bet.status === 'rejected') return payouts.find((p) => p.kind === 'refund' && p.race_id === bet.race_id);
  return payouts.find((p) => p.race_id === bet.race_id);
}

/** The player's recent tickets, with automatic payout status and proof links. */
const MyTickets = ({ me, onShare }: { me: Me; onShare?: (bet: Bet) => void }) => {
  const bets = me.bets.slice(0, 8);
  if (!bets.length) return null;

  return (
    <section className="ticket p-4" aria-labelledby="tickets-title">
      <h2 id="tickets-title" className="mb-3 text-lg font-extrabold uppercase tracking-wider">
        Your tickets
      </h2>
      <ul className="flex flex-col divide-y-2 divide-dashed divide-ink/20">
        {bets.map((b) => {
          const s = STATUS[b.status];
          const payout = b.payout > 0 ? payoutFor(b, me.payouts) : undefined;
          return (
            <li key={b.signature} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <p className="text-sm">
                  <span className="font-mono-num font-medium">{formatUsdc(b.amount)}</span> USDC ·{' '}
                  {b.race_id !== null ? (
                    <Link to={`/races/${b.race_id}`} className="font-bold underline decoration-2 underline-offset-4">
                      Race #{b.race_id}
                    </Link>
                  ) : (
                    <span className="font-bold">Unmatched transfer</span>
                  )}
                </p>
                {payout && (
                  <p className="text-xs text-muted-foreground">
                    {payout.status === 'sent' && payout.signature ? (
                      <a
                        href={explorerTx(payout.signature)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-bold text-ink underline decoration-2 underline-offset-4"
                      >
                        Paid {formatUsdc(b.payout)} USDC · view transfer
                      </a>
                    ) : payout.status === 'failed' ? (
                      'Payout needs attention, the house is retrying'
                    ) : (
                      `Paying ${formatUsdc(b.payout)} USDC…`
                    )}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'rounded-full border-2 border-ink px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider',
                    s.className,
                  )}
                >
                  {b.status === 'won' ? `+${formatUsdc(b.payout - b.amount)}` : s.label}
                </span>
                {b.status === 'won' && onShare && (
                  <button
                    type="button"
                    onClick={() => onShare(b)}
                    aria-label="Share this win"
                    className="grid h-11 w-11 place-items-center rounded-full border-2 border-ink bg-card transition-transform duration-150 active:translate-y-px"
                  >
                    <Share2 className="h-4 w-4" strokeWidth={2.5} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default MyTickets;

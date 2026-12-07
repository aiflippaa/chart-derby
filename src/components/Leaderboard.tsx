import { useEffect, useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { fetchLeaderboard, formatUsdc, shortAddress, type LeaderboardRange, type LeaderboardRow } from '@/lib/derbyApi';

const TABS: { range: LeaderboardRange; label: string }[] = [
  { range: 'today', label: 'Today' },
  { range: 'all', label: 'All time' },
];

function signedUsdc(base: number): string {
  if (base === 0) return '0';
  return `${base > 0 ? '+' : '−'}${formatUsdc(Math.abs(base))}`;
}

/** Top players by net winnings, for today (UTC) or all time. */
const Leaderboard = () => {
  const { publicKey } = useWallet();
  const me = publicKey?.toBase58() ?? null;
  const [range, setRange] = useState<LeaderboardRange>('today');
  const [rows, setRows] = useState<LeaderboardRow[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError(false);
    fetchLeaderboard(range)
      .then((r) => !cancelled && setRows(r))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [range, attempt]);

  return (
    <section className="ticket overflow-hidden" aria-labelledby="board-title">
      <div className="flex items-center justify-between gap-3 border-b-2 border-ink px-4 py-3">
        <h2 id="board-title" className="text-lg font-extrabold">
          Leaderboard
        </h2>
        <div role="tablist" aria-label="Leaderboard range" className="flex gap-1.5">
          {TABS.map((t) => (
            <button
              key={t.range}
              type="button"
              role="tab"
              aria-selected={range === t.range}
              onClick={() => setRange(t.range)}
              className={cn(
                'min-h-[44px] rounded-full border-2 border-ink px-3.5 text-sm font-bold transition-transform duration-150 active:translate-y-px',
                range === t.range ? 'bg-primary text-primary-foreground shadow-pop-sm' : 'bg-card text-ink',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="flex flex-col items-start gap-2 px-4 py-5">
          <p className="text-sm text-muted-foreground">Couldn’t load the board.</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="min-h-[44px] rounded-full border-2 border-ink bg-card px-4 text-sm font-bold"
          >
            Try again
          </button>
        </div>
      ) : !rows ? (
        <div className="flex flex-col gap-2 p-4" aria-busy>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[52px] rounded-xl bg-muted" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          {range === 'today' ? 'No settled bets yet today. Be the first on the board.' : 'No settled bets yet.'}
        </p>
      ) : (
        <ol>
          {rows.map((row, i) => {
            const mine = me === row.wallet;
            const winRate = row.bets > 0 ? Math.round((row.wins / row.bets) * 100) : 0;
            return (
              <li
                key={row.wallet}
                className={cn(
                  'flex min-h-[60px] items-center gap-3 px-4 py-2',
                  i < rows.length - 1 && 'border-b border-hairline',
                  mine && 'bg-gold/30',
                )}
              >
                <span
                  className={cn(
                    'grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-ink font-display text-sm font-extrabold',
                    i === 0 ? 'bg-gold text-gold-foreground' : 'bg-muted text-ink',
                  )}
                >
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono-num text-sm font-medium">
                    {shortAddress(row.wallet)}
                    {mine && (
                      <span className="ml-2 rounded-full border-2 border-ink bg-card px-1.5 py-px font-body text-[10px] font-bold uppercase tracking-wider">
                        You
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {row.bets} {row.bets === 1 ? 'bet' : 'bets'} · {row.wins} won · {winRate}% hit rate
                  </p>
                </div>
                <span
                  className={cn(
                    'font-mono-num shrink-0 rounded-lg border-2 border-ink bg-card px-2 py-1 text-sm',
                    row.net > 0 ? 'text-up' : row.net < 0 ? 'text-down' : 'text-muted-foreground',
                  )}
                >
                  {signedUsdc(row.net)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
};

export default Leaderboard;

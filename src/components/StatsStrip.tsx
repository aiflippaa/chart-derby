import { useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchStats, USDC_UNIT, type Stats } from '@/lib/derbyApi';

const REFRESH_MS = 60_000;

const compact = (n: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

/** Four lifetime numbers: races run, bets placed, USDC wagered, players. */
const StatsStrip = () => {
  const [stats, setStats] = useState<Stats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchStats()
        .then((s) => {
          if (cancelled) return;
          setStats(s);
          setFailed(false);
        })
        .catch(() => !cancelled && setFailed(true));
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (failed && !stats) return null;
  if (!stats) return <Skeleton className="h-[62px] rounded-2xl bg-muted" />;

  const items = [
    { label: 'Races run', value: compact(stats.races_run) },
    { label: 'Bets', value: compact(stats.total_bets) },
    { label: 'Wagered', value: compact(stats.total_wagered / USDC_UNIT) },
    { label: 'Players', value: compact(stats.unique_players) },
  ];

  return (
    <dl className="ticket grid grid-cols-4 divide-x-2 divide-dashed divide-ink/20 py-2.5" aria-label="Derby totals">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col items-center px-1">
          <dd className="font-display text-xl font-extrabold leading-tight">{item.value}</dd>
          <dt className="truncate text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            {item.label}
          </dt>
        </div>
      ))}
    </dl>
  );
};

export default StatsStrip;

import { useEffect, useState } from 'react';
import PageShell from '@/components/PageShell';
import PastRaceCard from '@/components/PastRaceCard';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchPastRaces, type Race } from '@/lib/derbyApi';

const REFRESH_MS = 30_000;

const Races = () => {
  const [races, setRaces] = useState<Race[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchPastRaces(40)
        .then((r) => {
          if (!cancelled) {
            setRaces(r);
            setError(null);
          }
        })
        .catch((e: Error) => !cancelled && setError(e.message));
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return (
    <PageShell>
      <div className="flex items-end justify-between gap-3">
        <h1 className="text-4xl font-extrabold leading-[1.05]">Results</h1>
        <span className="pb-1 text-sm font-semibold text-muted-foreground">A race every 7 min</span>
      </div>

      {error && !races && (
        <section className="ticket p-5 text-sm text-muted-foreground">Couldn’t load results. Retrying…</section>
      )}

      {!races && !error && (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-[76px] rounded-2xl bg-muted" />
          ))}
        </div>
      )}

      {races && races.length === 0 && (
        <section className="ticket p-5">
          <h2 className="text-2xl font-extrabold">No results yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">The first race is on the track. Check back after the finish.</p>
        </section>
      )}

      {races && races.length > 0 && (
        <ul className="flex flex-col gap-3">
          {races.map((race) => (
            <li key={race.id}>
              <PastRaceCard race={race} />
            </li>
          ))}
        </ul>
      )}
    </PageShell>
  );
};

export default Races;

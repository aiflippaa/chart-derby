import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import PageShell from '@/components/PageShell';
import FinishScreen from '@/components/FinishScreen';
import ScratchedCard from '@/components/ScratchedCard';
import ChainProof from '@/components/ChainProof';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchRace, type Race, type RaceProof } from '@/lib/derbyApi';

const RaceDetail = () => {
  const { id } = useParams();
  const [race, setRace] = useState<Race | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proof, setProof] = useState<RaceProof | null>(null);

  useEffect(() => {
    const raceId = Number(id);
    if (!Number.isFinite(raceId)) {
      setError('Race not found');
      return;
    }
    let cancelled = false;
    fetchRace(raceId)
      .then((r) => {
        if (cancelled) return;
        setRace(r.race);
        setProof(r.proof ?? null);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <PageShell>
      <Link
        to="/races"
        className="inline-flex min-h-[44px] items-center gap-1.5 self-start text-sm font-bold text-ink"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={2.5} /> All results
      </Link>

      {error && (
        <section className="ticket p-5">
          <h2 className="text-2xl font-extrabold">Race not found</h2>
          <p className="mt-1 text-sm text-muted-foreground">{error}</p>
        </section>
      )}

      {!race && !error && <Skeleton className="h-[520px] rounded-2xl bg-muted" />}

      {race?.status === 'finished' && <FinishScreen race={race} />}
      {race?.status === 'cancelled' && <ScratchedCard race={race} />}
      {race && (race.status === 'finished' || race.status === 'cancelled') && (
        <ChainProof race={race} proof={proof} />
      )}
      {race && (race.status === 'betting' || race.status === 'racing') && (
        <section className="ticket p-5">
          <h2 className="text-2xl font-extrabold">This race is still running</h2>
          <Link to="/" className="mt-3 inline-flex min-h-[48px] items-center rounded-full border-2 border-ink bg-primary px-5 font-bold text-primary-foreground shadow-pop-sm">
            Watch it live
          </Link>
        </section>
      )}
    </PageShell>
  );
};

export default RaceDetail;

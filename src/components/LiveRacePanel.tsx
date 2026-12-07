import CountdownCard from './CountdownCard';
import Commentary from './Commentary';
import RaceTrack from './RaceTrack';
import Standings from './Standings';
import { useCommentary } from '@/hooks/useCommentary';
import { computeStandings, type Standing } from '@/lib/raceMath';
import type { PriceMap, Race } from '@/lib/derbyApi';

type Props = {
  race: Race;
  phase: 'gate' | 'racing' | 'judging';
  startsAt: number;
  endsAt: number;
  bettingMs: number;
  raceMs: number;
  now: number;
  prices: PriceMap | null;
  version: number;
};

/** The current race: countdown, track, caller, and live order. */
const LiveRacePanel = ({ race, phase, startsAt, endsAt, bettingMs, raceMs, now, prices, version }: Props) => {
  const standings: Standing[] =
    phase === 'gate'
      ? race.horses.map((horse, lane) => ({ horse, lane, change: null }))
      : computeStandings(race, prices);

  const changes = Object.fromEntries(standings.map((s) => [s.horse.address, s.change]));
  const progress = phase === 'gate' ? 0 : phase === 'judging' ? 1 : Math.min(1, Math.max(0, (now - startsAt) / raceMs));
  const remaining = phase === 'gate' ? startsAt - now : Math.max(0, endsAt - now);
  const line = useCommentary(race.id, standings, phase, remaining, version);

  return (
    <div className="flex flex-col gap-4">
      <CountdownCard
        label={phase === 'gate' ? 'Betting closes in' : phase === 'judging' ? 'Stewards reviewing the line' : 'Race ends in'}
        remainingMs={phase === 'judging' ? 0 : remaining}
        totalMs={phase === 'gate' ? bettingMs : raceMs}
        phase={phase === 'gate' ? 'paddock' : phase === 'judging' ? 'judging' : 'live'}
        raceStartsAt={race.starts_at}
      />
      <Commentary line={line} />
      <RaceTrack horses={race.horses} changes={changes} progress={progress} running={phase === 'racing'} />
      <Standings
        rows={standings}
        title={phase === 'gate' ? 'Today’s field' : 'Live order'}
        pendingLabel={phase === 'gate' ? 'At gate' : '—'}
      />
    </div>
  );
};

export default LiveRacePanel;

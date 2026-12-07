import { useEffect, useRef, useState } from 'react';
import { formatPct, type Standing } from '@/lib/raceMath';

type Phase = 'gate' | 'racing' | 'judging';

/**
 * One-line race caller. Re-evaluates whenever fresh data arrives (`version`),
 * prioritising lead changes, then the final stretch, then rotating color.
 */
export function useCommentary(
  raceId: number | null,
  standings: Standing[],
  phase: Phase,
  remainingMs: number,
  version: number,
) {
  const [line, setLine] = useState('');
  const prevLeader = useRef<string | null>(null);
  const rotation = useRef(0);
  const raceRef = useRef<number | null>(null);
  const standingsRef = useRef(standings);
  const remainingRef = useRef(remainingMs);
  standingsRef.current = standings;
  remainingRef.current = remainingMs;

  useEffect(() => {
    if (raceRef.current !== raceId) {
      raceRef.current = raceId;
      prevLeader.current = null;
      rotation.current = 0;
    }
    const rows = standingsRef.current;

    if (phase === 'gate') {
      setLine(rows.length ? `${rows.length} trending tokens are loading into the gate` : 'Saddling up the next field');
      return;
    }
    if (phase === 'judging') {
      const leader = rows.find((r) => r.change !== null);
      setLine(leader ? `Photo finish! Stewards are checking the line, $${leader.horse.symbol} looks to have it` : 'Photo finish! Stewards are checking the line');
      return;
    }

    const ranked = rows.filter((r) => r.change !== null);
    if (ranked.length === 0) {
      setLine("And they're off!");
      return;
    }
    const leader = ranked[0];
    const second = ranked[1];
    const last = ranked[ranked.length - 1];
    const sym = (s: Standing) => `$${s.horse.symbol}`;
    const spread = (leader.change ?? 0) - (last.change ?? 0);

    let next: string;
    if (prevLeader.current === null) {
      next = `And they're off! ${sym(leader)} breaks in front at ${formatPct(leader.change)}`;
    } else if (prevLeader.current !== leader.horse.address) {
      next = `${sym(leader)} takes the lead at ${formatPct(leader.change)}`;
    } else if (remainingRef.current < 45_000) {
      next = `Into the final stretch, ${sym(leader)} still in front at ${formatPct(leader.change)}!`;
    } else if (spread < 0.05) {
      next = 'Neck and neck! Nothing between them yet';
    } else {
      const options = [
        `${sym(leader)} holds the lead at ${formatPct(leader.change)}`,
        second
          ? `${sym(second)} chasing hard, ${Math.abs((leader.change ?? 0) - (second.change ?? 0)).toFixed(2)}% off the pace`
          : `${sym(leader)} running alone out front`,
        `${sym(last)} brings up the rear at ${formatPct(last.change)}`,
      ];
      next = options[rotation.current % options.length];
      rotation.current += 1;
    }
    prevLeader.current = leader.horse.address;
    setLine(next);
  }, [version, phase, raceId]);

  return line;
}

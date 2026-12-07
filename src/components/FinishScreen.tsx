import { motion, useReducedMotion } from 'framer-motion';
import { Trophy } from 'lucide-react';
import Confetti from './Confetti';
import RaceTrack from './RaceTrack';
import Standings from './Standings';
import TokenAvatar from './TokenAvatar';
import { finalStandings, formatPct, formatRaceTime } from '@/lib/raceMath';
import type { Race } from '@/lib/derbyApi';

/** Official result: photo-finish frame, winner's circle, every horse's final %. */
const FinishScreen = ({ race }: { race: Race }) => {
  const reduceMotion = useReducedMotion();
  const rows = finalStandings(race);
  const winner = rows[0];
  const winnerLane = race.horses.findIndex((h) => h.address === race.winner_address);
  const changes = Object.fromEntries(rows.map((r) => [r.horse.address, r.change]));
  const finishTime = new Date(race.ends_at);

  return (
    <div className="flex flex-col gap-4">
      {/* Winner's circle */}
      <motion.section
        initial={{ y: 16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
        className="ticket relative overflow-hidden bg-gold p-5"
      >
        {/* Burst from the big logo (20px padding + half of the 88px logo) */}
        <Confetti className="left-16 top-1/2" />
        <div className="relative flex items-center gap-4">
          {winner && (
            <motion.div
              initial={reduceMotion ? false : { scale: 0.4, rotate: -14 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 220, damping: 14, delay: 0.15 }}
              className="shrink-0"
            >
              <TokenAvatar horse={winner.horse} lane={winnerLane < 0 ? 0 : winnerLane} size={88} />
            </motion.div>
          )}
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-gold-foreground/80">
              <Trophy className="h-4 w-4" strokeWidth={2.5} /> Winner · {formatRaceTime(race.starts_at)} race
            </p>
            <h2 className="truncate text-3xl font-extrabold leading-[1.05] text-gold-foreground">
              ${winner?.horse.symbol ?? '—'}
            </h2>
            <p className="font-mono-num whitespace-nowrap text-[2.6rem] font-medium leading-none text-gold-foreground">
              {formatPct(race.winner_change)}
            </p>
          </div>
        </div>
        <span className="animate-stamp absolute right-3 top-3 rounded-md border-[3px] border-primary px-2 py-0.5 font-display text-sm font-extrabold uppercase tracking-widest text-primary">
          Official
        </span>
      </motion.section>

      {/* Photo finish frame: winner frozen on the line */}
      <section className="ticket overflow-hidden p-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <h3 className="text-base font-extrabold uppercase tracking-wider">Photo finish</h3>
          <span className="font-mono-num text-xs text-muted-foreground">
            {finishTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        </div>
        <RaceTrack
          horses={race.horses}
          changes={changes}
          progress={1}
          running={false}
          winnerAddress={race.winner_address}
          photo
        />
      </section>

      <Standings rows={rows} title="Final order" winnerAddress={race.winner_address} />
    </div>
  );
};

export default FinishScreen;

import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import HorseSprite, { HOOF_LINE, SPRITE_ASPECT } from './HorseSprite';
import { cn } from '@/lib/utils';
import { formatPct, gallopStride, silk, trackPosition } from '@/lib/raceMath';
import type { Horse } from '@/lib/derbyApi';

type Props = {
  horses: Horse[];
  changes: Record<string, number | null>;
  progress: number; // 0 gate … 1 finish
  running: boolean; // gallop animation on/off
  winnerAddress?: string | null;
  photo?: boolean; // photo-finish styling: frozen frame, camera flash
};

const HORSE_W = 84;
const GATE_W = 28;
const FINISH_W = 16;
const RAIL_H = 16;
const SPRITE_H = HORSE_W * SPRITE_ASPECT;
const TAG_TOP = Math.round(SPRITE_H * HOOF_LINE) + 2;
const LANE_H = TAG_TOP + 24;
/** Nose position inside the sprite, as a fraction of its width. */
const NOSE = 0.98;
/** Decorative distance markers along the run. */
const MARKERS = [
  { label: '+1%', at: 0.25 },
  { label: '+2%', at: 0.5 },
  { label: '+3%', at: 0.75 },
];

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

type Momentum = { gain: Record<string, number>; bursts: Record<string, number> };

/**
 * Momentum = price gain (%) since the previous sample. `bursts` counts gains of
 * 1% or more so the speed trail replays on each one.
 */
function useMomentum(horses: Horse[], changes: Record<string, number | null>): Momentum {
  const ids = horses.map((h) => h.address).join('|');
  const values = horses.map((h) => changes[h.address] ?? 'x').join('|');
  const last = useRef<{ ids: string; values: Record<string, number | null> } | null>(null);
  const [momentum, setMomentum] = useState<Momentum>({ gain: {}, bursts: {} });

  useEffect(() => {
    const cur = Object.fromEntries(horses.map((h) => [h.address, changes[h.address] ?? null]));
    const prev = last.current;
    last.current = { ids, values: cur };
    if (!prev || prev.ids !== ids) {
      setMomentum({ gain: {}, bursts: {} });
      return;
    }
    setMomentum((old) => {
      const gain = { ...old.gain };
      const bursts = { ...old.bursts };
      let moved = false;
      for (const h of horses) {
        const a = prev.values[h.address];
        const b = cur[h.address];
        if (a === null || b === null || a === b) continue;
        const g = ((100 + b) / (100 + a) - 1) * 100;
        gain[h.address] = g;
        moved = true;
        if (g >= 1) bursts[h.address] = (bursts[h.address] ?? 0) + 1;
      }
      return moved ? { gain, bursts } : old;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, values]);

  return momentum;
}

const RaceTrack = ({ horses, changes, progress, running, winnerAddress, photo }: Props) => {
  const { ref, width } = useWidth<HTMLDivElement>();
  const reduceMotion = useReducedMotion();
  const momentum = useMomentum(horses, changes);
  const all = horses.map((h) => changes[h.address] ?? null);
  // Usable run: from the gate edge to where the horse's nose touches the finish line.
  const run = Math.max(0, width - GATE_W - FINISH_W - HORSE_W * NOSE);

  // Leader: the winner in a photo finish, otherwise the best % once the race has started.
  let leaderAddress: string | null = null;
  if (photo) {
    leaderAddress = winnerAddress ?? null;
  } else if (progress > 0) {
    let best = -Infinity;
    horses.forEach((h) => {
      const c = changes[h.address];
      if (c !== null && c !== undefined && c > best) {
        best = c;
        leaderAddress = h.address;
      }
    });
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-[1.25rem] border-2 border-ink shadow-pop',
        photo ? 'photo-film' : 'turf',
      )}
    >
      {photo && <div className="photo-flash" aria-hidden />}

      <div ref={ref} className="relative">
        {/* Distance markers: faint lines through every lane, labels in the top rail */}
        {width > 0 && (
          <div className="pointer-events-none absolute inset-0 z-0" aria-hidden>
            {MARKERS.map((m) => {
              const x = GATE_W + run * m.at + HORSE_W * NOSE;
              return (
                <div key={m.label} className="absolute inset-y-0" style={{ left: x }}>
                  <div
                    className={cn(
                      'absolute bottom-0 border-l border-dashed',
                      photo ? 'border-ink/15' : 'border-card/25',
                    )}
                    style={{ top: RAIL_H }}
                  />
                  <span
                    className="absolute -translate-x-1/2 font-mono-num text-[9px] font-medium leading-none text-ink/50"
                    style={{ top: 4 }}
                  >
                    {m.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Checkered finish line */}
        <div className="checker absolute inset-y-0 right-0 z-0 border-l-2 border-ink" style={{ width: FINISH_W }} />
        {photo && (
          <div
            className="absolute inset-y-0 z-20 w-[2px] bg-primary"
            style={{ right: FINISH_W + HORSE_W * (1 - NOSE) }}
          />
        )}

        {/* Top rail */}
        <div className={cn('border-b-2 border-ink', photo ? 'bg-card' : 'bg-rail')} style={{ height: RAIL_H }} />

        {horses.map((horse, lane) => {
          const change = changes[horse.address] ?? null;
          const pos = trackPosition(change, all, progress);
          const isLeader = leaderAddress === horse.address;
          const dim = photo && winnerAddress && horse.address !== winnerAddress;
          const stride = gallopStride(change, momentum.gain[horse.address] ?? 0);
          return (
            <div
              key={horse.address}
              className={cn(
                'relative border-ink/25',
                lane < horses.length - 1 && 'border-b-2 border-dashed',
                !photo && 'border-rail/50',
              )}
              style={{ height: LANE_H }}
            >
              {/* Gate / lane number */}
              <div
                className="absolute inset-y-0 left-0 z-10 flex items-center justify-center border-r-2 border-ink font-display text-sm font-extrabold text-primary-foreground"
                style={{ width: GATE_W, background: silk(lane) }}
              >
                {lane + 1}
              </div>

              <motion.div
                className="absolute top-0 z-10"
                style={{ left: GATE_W, width: HORSE_W, willChange: 'transform' }}
                initial={false}
                animate={{ x: run * pos }}
                transition={
                  reduceMotion
                    ? { duration: 0.3 }
                    : { type: 'spring', stiffness: 40, damping: 18, mass: 1.2 }
                }
              >
                <HorseSprite
                  horse={horse}
                  lane={lane}
                  width={HORSE_W}
                  stride={stride}
                  running={running}
                  leader={isLeader}
                  trailKey={momentum.bursts[horse.address] ?? 0}
                  dim={!!dim}
                />
                <div
                  className={cn(
                    'absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border-[1.5px] border-ink px-2 py-px text-[11px] font-bold leading-[1.35]',
                    change === null ? 'bg-muted text-ink' : change >= 0 ? 'bg-up text-card' : 'bg-down text-card',
                  )}
                  style={{ top: TAG_TOP }}
                >
                  ${horse.symbol} <span className="font-mono-num">{formatPct(change)}</span>
                </div>
              </motion.div>
            </div>
          );
        })}
      </div>

      <div className={cn('h-2 border-t-2 border-ink', photo ? 'bg-card' : 'bg-rail')} />
    </div>
  );
};

export default RaceTrack;

import { cn } from '@/lib/utils';
import { formatCountdown, formatRaceTime } from '@/lib/raceMath';

type Props = {
  label: string;
  remainingMs: number;
  totalMs: number;
  phase: 'paddock' | 'live' | 'judging' | 'scratched';
  raceStartsAt: string;
};

const PHASE_CHIP: Record<Props['phase'], { text: string; className: string }> = {
  paddock: { text: 'Paddock', className: 'bg-gold text-gold-foreground' },
  live: { text: 'Live', className: 'bg-primary text-primary-foreground' },
  judging: { text: 'Photo finish', className: 'bg-ink text-card' },
  scratched: { text: 'Scratched', className: 'bg-muted text-ink' },
};

const CountdownCard = ({ label, remainingMs, totalMs, phase, raceStartsAt }: Props) => {
  const chip = PHASE_CHIP[phase];
  const pct = totalMs > 0 ? Math.min(100, Math.max(0, (1 - remainingMs / totalMs) * 100)) : 100;

  return (
    <section className="ticket overflow-hidden" aria-live="polite">
      <div className="flex items-start justify-between gap-3 p-4 pb-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-muted-foreground">{label}</p>
          <p className="font-mono-num text-[3.25rem] font-medium leading-none tracking-tight text-ink">
            {formatCountdown(remainingMs)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border-2 border-ink px-3 py-1 text-xs font-bold uppercase tracking-wider',
              chip.className,
            )}
          >
            {phase === 'live' && <span className="animate-pulse-dot h-2 w-2 rounded-full bg-primary-foreground" />}
            {chip.text}
          </span>
          <span className="text-xs font-semibold text-muted-foreground">
            Post time {formatRaceTime(raceStartsAt)}
          </span>
        </div>
      </div>
      <div className="h-2.5 border-t-2 border-ink bg-muted">
        <div
          className={cn('h-full transition-[width] duration-300 ease-linear', phase === 'live' ? 'bg-primary' : 'bg-gold')}
          style={{ width: `${pct}%` }}
        />
      </div>
    </section>
  );
};

export default CountdownCard;

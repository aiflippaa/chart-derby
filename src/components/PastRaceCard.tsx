import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import TokenAvatar from './TokenAvatar';
import { cn } from '@/lib/utils';
import { formatPct, formatRaceDay, formatRaceTime } from '@/lib/raceMath';
import type { Race } from '@/lib/derbyApi';

const PastRaceCard = ({ race }: { race: Race }) => {
  const lane = race.horses.findIndex((h) => h.address === race.winner_address);
  const winner = lane >= 0 ? race.horses[lane] : null;
  const scratched = race.status === 'cancelled';

  return (
    <Link
      to={`/races/${race.id}`}
      className="ticket flex min-h-[76px] items-center gap-3 px-4 py-3 transition-transform duration-150 active:translate-x-px active:translate-y-px active:shadow-pop-sm"
    >
      <div className="w-14 shrink-0">
        <p className="font-mono-num text-base leading-tight text-ink">{formatRaceTime(race.starts_at)}</p>
        <p className="text-[11px] font-semibold text-muted-foreground">{formatRaceDay(race.starts_at)}</p>
      </div>

      {winner && !scratched ? (
        <>
          <TokenAvatar horse={winner} lane={lane} size={40} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-lg font-extrabold leading-tight">${winner.symbol}</p>
            <p className="truncate text-xs text-muted-foreground">beat {race.horses.length - 1} others</p>
          </div>
          <span
            className={cn(
              'font-mono-num rounded-lg border-2 border-ink bg-gold px-2 py-1 text-sm',
              (race.winner_change ?? 0) >= 0 ? 'text-ink' : 'text-down',
            )}
          >
            {formatPct(race.winner_change)}
          </span>
        </>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-extrabold leading-tight text-muted-foreground">Scratched</p>
          <p className="truncate text-xs text-muted-foreground">{race.cancel_reason ?? 'No price data'}</p>
        </div>
      )}
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
    </Link>
  );
};

export default PastRaceCard;

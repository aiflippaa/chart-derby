import { Flag } from 'lucide-react';
import type { Race } from '@/lib/derbyApi';
import { formatRaceTime } from '@/lib/raceMath';

const ScratchedCard = ({ race }: { race: Race }) => (
  <section className="ticket flex items-start gap-4 p-5">
    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full border-2 border-ink bg-muted">
      <Flag className="h-5 w-5 text-ink" strokeWidth={2.5} />
    </span>
    <div>
      <h2 className="text-2xl font-extrabold leading-tight">Race scratched</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        The {formatRaceTime(race.starts_at)} race was called off: {race.cancel_reason ?? 'price data unavailable'}.
        No result is recorded. The next race opens on the clock.
      </p>
    </div>
  </section>
);

export default ScratchedCard;

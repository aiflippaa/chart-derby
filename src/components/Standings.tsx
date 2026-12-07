import { motion } from 'framer-motion';
import TokenAvatar from './TokenAvatar';
import { cn } from '@/lib/utils';
import { formatPct, type Standing } from '@/lib/raceMath';

type Props = {
  rows: Standing[];
  title: string;
  pendingLabel?: string; // shown instead of % before the start
  winnerAddress?: string | null;
};

const Standings = ({ rows, title, pendingLabel = 'At gate', winnerAddress }: Props) => (
  <section className="ticket overflow-hidden">
    <h2 className="border-b-2 border-ink px-4 py-3 text-lg font-extrabold">{title}</h2>
    <ol>
      {rows.map((row, i) => {
        const isWinner = winnerAddress === row.horse.address;
        return (
          <motion.li
            layout
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            key={row.horse.address}
            className={cn(
              'flex min-h-[64px] items-center gap-3 px-4 py-2',
              i < rows.length - 1 && 'border-b border-hairline',
              isWinner && 'bg-gold/30',
            )}
          >
            <span className="w-5 font-display text-lg font-extrabold text-muted-foreground">
              {row.change === null ? '·' : i + 1}
            </span>
            <TokenAvatar horse={row.horse} lane={row.lane} size={38} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-base font-extrabold leading-tight">${row.horse.symbol}</p>
              <p className="truncate text-xs text-muted-foreground">{row.horse.name}</p>
            </div>
            <span
              className={cn(
                'font-mono-num rounded-lg border-2 border-ink px-2 py-1 text-sm',
                row.change === null
                  ? 'bg-muted text-muted-foreground'
                  : row.change >= 0
                    ? 'bg-card text-up'
                    : 'bg-card text-down',
              )}
            >
              {row.change === null ? pendingLabel : formatPct(row.change)}
            </span>
          </motion.li>
        );
      })}
    </ol>
  </section>
);

export default Standings;

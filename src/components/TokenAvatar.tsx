import { useState } from 'react';
import { cn } from '@/lib/utils';
import { silk } from '@/lib/raceMath';
import type { Horse } from '@/lib/derbyApi';

type Props = {
  horse: Horse;
  lane: number;
  size?: number;
  className?: string;
  muted?: boolean;
};

/** Token logo inside a silk-colored ring. Falls back to initials. */
const TokenAvatar = ({ horse, lane, size = 36, className, muted }: Props) => {
  const [failed, setFailed] = useState(false);
  const showImage = horse.image && !failed;

  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-ink bg-card',
        muted && 'grayscale',
        className,
      )}
      style={{ width: size, height: size, boxShadow: `0 0 0 3px ${silk(lane)}` }}
    >
      {showImage ? (
        <img
          src={horse.image!}
          alt={horse.symbol}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className="font-display font-extrabold text-primary-foreground"
          style={{ fontSize: size * 0.36, background: silk(lane), width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}
        >
          {horse.symbol.slice(0, 2).toUpperCase()}
        </span>
      )}
    </span>
  );
};

export default TokenAvatar;

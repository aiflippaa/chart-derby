import { useMemo, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

const COLORS = ['--silk-1', '--silk-2', '--silk-3', '--silk-4', '--silk-5', '--gold'];

/**
 * One-shot confetti burst, pure CSS. The container is a zero-size anchor:
 * position it with className (e.g. "left-16 top-1/2"). Hidden under
 * prefers-reduced-motion.
 */
const Confetti = ({ count = 34, className }: { count?: number; className?: string }) => {
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
        const dist = 90 + Math.random() * 130;
        return {
          dx: Math.round(Math.cos(angle) * dist),
          dy: Math.round(Math.sin(angle) * dist * 0.8 - 40),
          rot: Math.round((Math.random() - 0.5) * 720),
          delay: Math.round(Math.random() * 140),
          color: COLORS[i % COLORS.length],
          w: 6 + Math.round(Math.random() * 4),
          h: 9 + Math.round(Math.random() * 5),
        };
      }),
    [count],
  );

  return (
    <div className={cn('confetti', className)} aria-hidden>
      {pieces.map((p, i) => (
        <span
          key={i}
          style={
            {
              width: p.w,
              height: p.h,
              '--dx': `${p.dx}px`,
              '--dy': `${p.dy}px`,
              '--rot': `${p.rot}deg`,
              '--d': `${p.delay}ms`,
              '--c': `hsl(var(${p.color}))`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
};

export default Confetti;

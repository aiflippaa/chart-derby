import { memo, useId, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { silk } from '@/lib/raceMath';
import type { Horse } from '@/lib/derbyApi';

type Props = {
  horse: Horse;
  lane: number;
  width: number;
  /** Seconds per gallop stride. Lower is faster. */
  stride: number;
  running: boolean;
  leader: boolean;
  /** Increments each time the horse gains 1%+ between samples; replays the speed trail. */
  trailKey: number;
  dim?: boolean;
};

// Side view, facing right. Extra headroom above for the crown.
const VIEW_W = 120;
const VIEW_H = 94;
export const SPRITE_ASPECT = VIEW_H / VIEW_W;

/** Lowest point of the hooves, as a fraction of the sprite height. */
export const HOOF_LINE = (72 + 14) / VIEW_H;

/**
 * Transparent SVG racehorse with a jockey in the lane's silks. The saddle cloth
 * carries the token logo (ringed in the lane color) and the lane number.
 * Two leg frames swap on a steps() timer; speed comes from --stride.
 */
const HorseSprite = ({ horse, lane, width, stride, running, leader, trailKey, dim }: Props) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [failed, setFailed] = useState(false);
  const color = silk(lane);
  const showLogo = !!horse.image && !failed;

  return (
    <div
      className={cn('hs relative', running && 'hs-run', dim && 'opacity-60 grayscale')}
      style={{ width, height: width * SPRITE_ASPECT, '--stride': `${stride}s` } as CSSProperties}
    >
      {trailKey > 0 && (
        <div key={trailKey} className="hs-trail" style={{ '--trail': color } as CSSProperties} aria-hidden>
          <i />
          <i />
          <i />
        </div>
      )}

      <div className="hs-dust" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} style={{ '--i': i } as CSSProperties} />
        ))}
      </div>

      <div className="hs-bob h-full w-full">
        <svg
          viewBox={`0 -14 ${VIEW_W} ${VIEW_H}`}
          width="100%"
          height="100%"
          overflow="visible"
          aria-hidden
          focusable="false"
        >
          <defs>
            <radialGradient id={`glow-${uid}`}>
              <stop offset="0%" className="hs-glow-stop-a" />
              <stop offset="100%" className="hs-glow-stop-b" />
            </radialGradient>
            <clipPath id={`logo-${uid}`}>
              <circle cx="57" cy="38.5" r="7" />
            </clipPath>
          </defs>

          {/* Ground shadow */}
          <ellipse className="hs-shadow" cx="60" cy="76" rx="40" ry="3" />

          {/* Leader glow */}
          {leader && <ellipse className="hs-glow" cx="62" cy="32" rx="64" ry="46" fill={`url(#glow-${uid})`} />}

          {/* Tail */}
          <path className="hs-mane" d="M32 33 C22 28 12 33 6 46 C9 52 12 50 14 47 C20 44 26 44 33 45 Z" />

          {/* Legs, frame A: extended stride */}
          <g className="hs-frame-a">
            <path className="hs-leg-far" d="M42 48 L32 58 L22 69" />
            <path className="hs-leg-far" d="M80 48 L90 58 L99 69" />
            <path className="hs-leg" d="M38 49 L26 57 L13 66" />
            <path className="hs-leg" d="M84 49 L96 56 L108 65" />
            <circle className="hs-hoof" cx="22" cy="69" r="2.8" />
            <circle className="hs-hoof" cx="99" cy="69" r="2.8" />
            <circle className="hs-hoof" cx="13" cy="66" r="2.8" />
            <circle className="hs-hoof" cx="108" cy="65" r="2.8" />
          </g>

          {/* Legs, frame B: gathered under the body */}
          <g className="hs-frame-b">
            <path className="hs-leg-far" d="M42 48 L50 60 L42 68" />
            <path className="hs-leg-far" d="M80 48 L80 60 L70 66" />
            <path className="hs-leg" d="M38 49 L44 62 L34 69" />
            <path className="hs-leg" d="M84 49 L90 60 L82 68" />
            <circle className="hs-hoof" cx="42" cy="68" r="2.8" />
            <circle className="hs-hoof" cx="70" cy="66" r="2.8" />
            <circle className="hs-hoof" cx="34" cy="69" r="2.8" />
            <circle className="hs-hoof" cx="82" cy="68" r="2.8" />
          </g>

          {/* Body, neck, head */}
          <path
            className="hs-coat"
            d="M28 36 C28 28 42 25 58 26 C72 27 84 26 91 31 L97 40 C95 49 88 55 76 55 C62 56 46 56 36 54 C30 51 28 44 28 36 Z"
          />
          <path className="hs-coat" d="M82 33 L93 12 L101 16 L99 30 L95 46 L82 46 Z" />
          <path
            className="hs-coat"
            d="M95 11 L104 9 C108 13 115 21 119 29 C120 33 116 35 112 33 L101 25 C97 22 95 18 95 11 Z"
          />
          <path className="hs-coat-dark" d="M99 10 L100 3 L104 9 Z" />
          <path className="hs-mane" d="M80 32 L91 10 L96 11 L89 36 Z" />
          <circle className="hs-hoof" cx="103" cy="17" r="1.1" />

          {/* Saddle cloth */}
          <rect className="hs-cloth" x="45" y="28" width="30" height="21" rx="5" stroke={color} strokeWidth="2" />
          <circle cx="57" cy="38.5" r="9" fill={color} stroke="hsl(var(--ink))" strokeWidth="0.8" />
          {showLogo ? (
            <>
              <circle cx="57" cy="38.5" r="7" className="hs-cloth" />
              <image
                href={horse.image!}
                x="50"
                y="31.5"
                width="14"
                height="14"
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#logo-${uid})`}
                onError={() => setFailed(true)}
              />
            </>
          ) : (
            <text
              x="57"
              y="41.4"
              textAnchor="middle"
              fontSize="7.5"
              fontWeight="800"
              className="hs-initials"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {horse.symbol.slice(0, 2).toUpperCase()}
            </text>
          )}
          <text
            x="70.5"
            y="42"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="800"
            className="hs-num"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {lane + 1}
          </text>

          {/* Jockey: breeches and boot, silks, reins, helmet */}
          <path className="hs-breeches-edge" d="M55 27 L67 32 L63 38" />
          <path className="hs-breeches" d="M55 27 L67 32 L63 38" />
          <path className="hs-rein" d="M82 21 L99 20" />
          <path className="hs-breeches-edge" d="M70 14 L82 21" />
          <path d="M70 14 L82 21" stroke={color} strokeWidth="3.4" strokeLinecap="round" fill="none" />
          <path
            className="hs-outline"
            fill={color}
            d="M52 27 C52 20 60 12 72 10 L77 16 C70 18 66 24 64 29 Z"
          />
          <circle className="hs-skin hs-outline" cx="76.5" cy="9.5" r="4.2" />
          <circle className="hs-outline" fill={color} cx="74.5" cy="7.2" r="4.6" />

          {/* Leader crown */}
          {leader && (
            <path
              className="hs-gold hs-outline"
              d="M66 1 L67 -9 L72 -4 L75 -12 L78 -4 L83 -9 L84 1 Z"
            />
          )}
        </svg>
      </div>
    </div>
  );
};

export default memo(HorseSprite);

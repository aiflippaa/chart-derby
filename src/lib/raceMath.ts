import type { Horse, PriceMap, Race } from './derbyApi';

export type Standing = {
  horse: Horse;
  lane: number; // index in race.horses, drives silk color
  change: number | null; // % change from start price
};

export function pctChange(start: number | undefined, now: number | undefined): number | null {
  if (!start || !now || start <= 0) return null;
  return (now / start - 1) * 100;
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function formatRaceTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatRaceDay(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Silk color for a lane, as a CSS token reference. */
export function silk(lane: number): string {
  return `hsl(var(--silk-${(lane % 5) + 1}))`;
}

/**
 * Seconds per gallop stride (lower = faster). Scales with momentum: the price
 * gain (%) since the previous sample. Horses in the red move slower.
 */
export function gallopStride(change: number | null, gain: number): number {
  let speed = 1 + 0.5 * Math.max(-1, Math.min(2, gain));
  if (change === null) speed = 0.8;
  else if (change < 0) speed *= 0.6;
  speed = Math.max(0.4, Math.min(1.7, speed));
  return Math.max(0.28, Math.min(1.1, 0.5 / speed));
}

/** Standings sorted best first. Horses without data keep lane order. */
export function computeStandings(race: Race, prices: PriceMap | null | undefined): Standing[] {
  const rows: Standing[] = race.horses.map((horse, lane) => ({
    horse,
    lane,
    change: pctChange(race.start_prices?.[horse.address], prices?.[horse.address]),
  }));
  return sortStandings(rows);
}

export function finalStandings(race: Race): Standing[] {
  const byAddress = new Map((race.results ?? []).map((r) => [r.address, r.change]));
  const rows: Standing[] = race.horses.map((horse, lane) => ({
    horse,
    lane,
    change: byAddress.has(horse.address) ? byAddress.get(horse.address)! : null,
  }));
  return sortStandings(rows);
}

function sortStandings(rows: Standing[]): Standing[] {
  return [...rows].sort((a, b) => {
    if (a.change === null && b.change === null) return a.lane - b.lane;
    if (a.change === null) return 1;
    if (b.change === null) return -1;
    return b.change - a.change;
  });
}

/**
 * Horizontal position on the track, 0 (gate) … 1 (finish line).
 * Time moves the whole field forward; % change spreads them so the leader is
 * always in front. At the finish the winner sits exactly on the line.
 */
export function trackPosition(
  change: number | null,
  allChanges: (number | null)[],
  progress: number,
): number {
  if (progress <= 0) return 0;
  const vals = allChanges.filter((v): v is number => v !== null);
  const TIME_SHARE = 0.6;
  const base = TIME_SHARE * Math.min(1, progress);
  if (change === null || vals.length === 0) return base;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const spread = Math.max(max - min, 0.4); // avoid wild jumps when the field is flat
  const rel = (change - min) / spread;
  return Math.min(1, base + (1 - TIME_SHARE) * rel);
}

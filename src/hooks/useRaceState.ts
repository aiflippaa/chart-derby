import { useEffect, useRef, useState } from 'react';
import { fetchRaceState, type RaceState } from '@/lib/derbyApi';

const POLL_MS = 4_000;

/**
 * Polls /api/state and keeps a server-synced clock ticking for countdowns.
 * Pauses polling while the tab is hidden (saves battery on iPhone).
 */
export function useRaceState() {
  const [state, setState] = useState<RaceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const offsetRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async () => {
      const sentAt = Date.now();
      try {
        const next = await fetchRaceState();
        if (cancelled) return;
        const receivedAt = Date.now();
        offsetRef.current = next.serverNow - (sentAt + receivedAt) / 2;
        setState(next);
        setError(null);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled && document.visibilityState === 'visible') {
          timer = setTimeout(load, POLL_MS);
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        load();
      }
    };

    load();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offsetRef.current), 250);
    return () => clearInterval(id);
  }, []);

  return { state, error, now };
}

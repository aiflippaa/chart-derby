import { useEffect, useRef } from 'react';
import type { Bet, Me } from '@/lib/derbyApi';

/**
 * Calls `onWin` when a ticket the player was already holding flips to "won"
 * while the page is open. The first load for a wallet only records the
 * current state, so old wins never pop up on a fresh visit.
 */
export function useWinCelebration(me: Me | null, onWin: (bet: Bet) => void) {
  const seen = useRef<{ wallet: string; status: Map<string, Bet['status']> } | null>(null);
  const callback = useRef(onWin);
  callback.current = onWin;

  useEffect(() => {
    if (!me) {
      seen.current = null;
      return;
    }
    const prev = seen.current;
    seen.current = { wallet: me.wallet, status: new Map(me.bets.map((b) => [b.signature, b.status])) };
    if (!prev || prev.wallet !== me.wallet) return;

    const wins = me.bets.filter((b) => {
      const before = prev.status.get(b.signature);
      return b.status === 'won' && before !== undefined && before !== 'won';
    });
    if (wins.length === 0) return;
    callback.current(wins.reduce((a, b) => (b.payout > a.payout ? b : a)));
  }, [me]);
}

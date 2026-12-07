import { useCallback, useEffect, useRef, useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { fetchMe, type Me } from '@/lib/derbyApi';

const POLL_MS = 6_000;

/**
 * The connected player's Derby USDC balance, faucet status, bets and payouts.
 * Polls while the tab is visible; `refresh()` forces an immediate reload.
 */
export function useMe() {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(false);
  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  const refresh = useCallback(async () => {
    const w = walletRef.current;
    if (!w) return;
    try {
      const next = await fetchMe(w);
      if (walletRef.current === w) setMe(next);
    } catch {
      // keep the last good value; the next poll retries
    }
  }, []);

  useEffect(() => {
    setMe(null);
    if (!wallet) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const loop = async () => {
      setLoading(true);
      await refresh();
      if (cancelled) return;
      setLoading(false);
      if (document.visibilityState === 'visible') timer = setTimeout(loop, POLL_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        loop();
      }
    };

    loop();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [wallet, refresh]);

  return { wallet, me, loading, refresh };
}

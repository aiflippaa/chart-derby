import { useState, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';
import PageShell from '@/components/PageShell';
import LiveRacePanel from '@/components/LiveRacePanel';
import FinishScreen from '@/components/FinishScreen';
import ScratchedCard from '@/components/ScratchedCard';
import CountdownCard from '@/components/CountdownCard';
import BetSlip from '@/components/BetSlip';
import MyTickets from '@/components/MyTickets';
import StatsStrip from '@/components/StatsStrip';
import ShareWinDialog from '@/components/ShareWinDialog';
import { useMe } from '@/hooks/useMe';
import { useWinCelebration } from '@/hooks/useWinCelebration';
import { Skeleton } from '@/components/ui/skeleton';
import { useRaceState } from '@/hooks/useRaceState';
import { formatCountdown } from '@/lib/raceMath';
import type { Bet, RaceState } from '@/lib/derbyApi';

const RESULT_SPOTLIGHT_MS = 75_000;

function livePricesFor(state: RaceState, raceId: number) {
  if (state.liveRaceId !== raceId) return null;
  return state.livePrices ?? state.samples[state.samples.length - 1]?.prices ?? null;
}

const LoadingView = () => (
  <div className="flex flex-col gap-4" aria-busy>
    <Skeleton className="h-[120px] rounded-2xl bg-muted" />
    <Skeleton className="h-[52px] rounded-2xl bg-muted" />
    <Skeleton className="h-[400px] rounded-[1.25rem] bg-muted" />
  </div>
);

const Index = () => {
  const { state, error, now } = useRaceState();
  const { me, refresh: refreshMe } = useMe();
  const [dismissedResult, setDismissedResult] = useState<number | null>(null);
  const [shareBet, setShareBet] = useState<Bet | null>(null);
  useWinCelebration(me, setShareBet);

  if (!state) {
    return (
      <PageShell>
        {error ? (
          <section className="ticket p-5">
            <h2 className="text-2xl font-extrabold">The track is closed</h2>
            <p className="mt-1 text-sm text-muted-foreground">Couldn’t reach the race office. Retrying…</p>
          </section>
        ) : (
          <LoadingView />
        )}
      </PageShell>
    );
  }

  const { clock, current, previous, config } = state;
  const startsAt = Date.parse(clock.startsAt);
  const endsAt = Date.parse(clock.endsAt);
  const version = state.serverNow;

  // Previous race still being settled → show it at the finish line.
  const judgingPrev = previous?.status === 'racing' ? previous : null;
  const showResult =
    !judgingPrev &&
    previous?.status === 'finished' &&
    now < Date.parse(previous.ends_at) + RESULT_SPOTLIGHT_MS &&
    dismissedResult !== previous.id;

  let body: ReactNode;

  if (judgingPrev) {
    body = (
      <LiveRacePanel
        race={judgingPrev}
        phase="judging"
        startsAt={Date.parse(judgingPrev.starts_at)}
        endsAt={Date.parse(judgingPrev.ends_at)}
        bettingMs={config.bettingMs}
        raceMs={config.raceMs}
        now={now}
        prices={livePricesFor(state, judgingPrev.id)}
        version={version}
      />
    );
  } else if (!current) {
    body = (
      <div className="flex flex-col gap-4">
        <CountdownCard
          label="Saddling up · betting closes in"
          remainingMs={startsAt - now}
          totalMs={config.bettingMs}
          phase="paddock"
          raceStartsAt={clock.startsAt}
        />
        <section className="ticket p-5">
          <h2 className="text-2xl font-extrabold">Picking the field</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Pulling the hottest trending Solana tokens from CoinGecko…
          </p>
        </section>
      </div>
    );
  } else if (current.status === 'cancelled') {
    body = (
      <div className="flex flex-col gap-4">
        <CountdownCard
          label="Next race opens in"
          remainingMs={endsAt - now}
          totalMs={config.cycleMs}
          phase="scratched"
          raceStartsAt={current.starts_at}
        />
        <ScratchedCard race={current} />
      </div>
    );
  } else {
    const phase = now < startsAt ? 'gate' : now >= endsAt ? 'judging' : 'racing';
    body = (
      <LiveRacePanel
        race={current}
        phase={phase}
        startsAt={startsAt}
        endsAt={endsAt}
        bettingMs={config.bettingMs}
        raceMs={config.raceMs}
        now={now}
        prices={livePricesFor(state, current.id)}
        version={version}
      />
    );
  }

  return (
    <PageShell>
      <StatsStrip />
      {showResult && previous ? (
        <>
          <FinishScreen race={previous} />
          <button
            type="button"
            onClick={() => setDismissedResult(previous.id)}
            className="ticket flex min-h-[64px] items-center justify-between gap-3 bg-primary px-5 text-left text-primary-foreground transition-transform duration-150 active:translate-x-px active:translate-y-px active:shadow-pop-sm"
          >
            <span>
              <span className="block text-xs font-bold uppercase tracking-widest opacity-80">Next race</span>
              <span className="font-display text-lg font-extrabold">
                {now < startsAt ? `Betting closes in ${formatCountdown(startsAt - now)}` : 'Racing now'}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 text-sm font-bold">
              See the field <ArrowDown className="h-4 w-4" strokeWidth={2.5} />
            </span>
          </button>
        </>
      ) : (
        body
      )}

      {current?.status === 'betting' && now < startsAt && (
        <BetSlip
          race={current}
          pool={state.pools?.[current.id]}
          closesInMs={startsAt - now}
          enabled={state.betting?.enabled ?? false}
          me={me}
          onChange={refreshMe}
        />
      )}

      {me && <MyTickets me={me} onShare={setShareBet} />}
      <ShareWinDialog bet={shareBet} onClose={() => setShareBet(null)} />
    </PageShell>
  );
};

export default Index;

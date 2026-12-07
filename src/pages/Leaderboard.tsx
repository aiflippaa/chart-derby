import PageShell from '@/components/PageShell';
import StatsStrip from '@/components/StatsStrip';
import Leaderboard from '@/components/Leaderboard';

const LeaderboardPage = () => (
  <PageShell>
    <h1 className="text-3xl font-extrabold">Top players</h1>
    <StatsStrip />
    <Leaderboard />
    <p className="pb-2 text-xs text-muted-foreground">
      Ranked by net Derby USDC (paid out minus staked) on settled races. Test tokens only.
    </p>
  </PageShell>
);

export default LeaderboardPage;

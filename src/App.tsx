import { Routes, Route } from 'react-router-dom';
import { Toaster } from '@/components/ui/toaster';
import WalletProviders from '@/components/WalletProviders';
import NotFound from './pages/NotFound';
import Index from './pages/Index';
import Races from './pages/Races';
import RaceDetail from './pages/RaceDetail';
import LeaderboardPage from './pages/Leaderboard';

const App = () => (
  <WalletProviders>
    <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/races" element={<Races />} />
      <Route path="/races/:id" element={<RaceDetail />} />
      <Route path="/leaderboard" element={<LeaderboardPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
    <Toaster />
  </WalletProviders>
);

export default App;

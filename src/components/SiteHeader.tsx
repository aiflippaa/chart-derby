import { NavLink, Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import WalletButton from './WalletButton';

const navItems = [
  { to: '/', label: 'Live', end: true },
  { to: '/races', label: 'Results', end: false },
  { to: '/leaderboard', label: 'Leaderboard', end: false },
];

const Nav = ({ className }: { className?: string }) => (
  <nav className={cn('gap-1.5', className)}>
    {navItems.map((item) => (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        className={({ isActive }) =>
          cn(
            'inline-flex min-h-[44px] items-center rounded-full border-2 border-ink px-3.5 text-sm font-bold transition-transform duration-150 active:translate-y-px',
            isActive ? 'bg-primary text-primary-foreground shadow-pop-sm' : 'bg-card text-ink',
          )
        }
      >
        {item.label}
      </NavLink>
    ))}
  </nav>
);

const SiteHeader = () => (
  <header className="safe-top sticky top-0 z-40 border-b-2 border-ink bg-background/95">
    <div className="mx-auto flex max-w-2xl flex-col gap-2 px-4 pb-3">
      <div className="flex items-center justify-between gap-3">
        <Link to="/" className="flex min-h-[44px] items-center gap-2" aria-label="Chart Derby home">
          <span className="checker h-8 w-8 rounded-md border-2 border-ink" aria-hidden />
          <span className="font-display text-xl font-extrabold leading-none tracking-tight">
            Chart<span className="text-primary">Derby</span>
          </span>
        </Link>
        <div className="flex items-center gap-1.5">
          <Nav className="hidden sm:flex" />
          <WalletButton />
        </div>
      </div>
      <Nav className="flex sm:hidden" />
    </div>
  </header>
);

export default SiteHeader;

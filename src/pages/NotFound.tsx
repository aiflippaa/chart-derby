import { Link } from 'react-router-dom';
import PageShell from '@/components/PageShell';

const NotFound = () => (
  <PageShell>
    <section className="ticket p-6">
      <h1 className="text-4xl font-extrabold leading-[1.05]">Wrong track</h1>
      <p className="mt-2 text-sm text-muted-foreground">This page jumped the rail.</p>
      <Link
        to="/"
        className="mt-4 inline-flex min-h-[48px] items-center rounded-full border-2 border-ink bg-primary px-5 font-bold text-primary-foreground shadow-pop-sm"
      >
        Back to the live race
      </Link>
    </section>
  </PageShell>
);

export default NotFound;

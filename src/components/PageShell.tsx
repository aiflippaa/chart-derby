import type { ReactNode } from 'react';
import SiteHeader from './SiteHeader';
import SiteFooter from './SiteFooter';

const PageShell = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-[100dvh] flex-col">
    <SiteHeader />
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pt-4">{children}</main>
    <SiteFooter />
  </div>
);

export default PageShell;

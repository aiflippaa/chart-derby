const SiteFooter = () => (
  <footer className="safe-bottom mt-10 border-t-2 border-ink bg-card">
    <div className="mx-auto flex max-w-2xl flex-col items-center gap-1 px-4 pt-4 text-center">
      <a
        href="https://www.coingecko.com"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-[44px] items-center text-sm font-bold text-ink underline decoration-2 underline-offset-4"
      >
        Data by CoinGecko
      </a>
      <p className="text-xs text-muted-foreground">
        Horses are the top trending Solana tokens. For fun only, not financial advice.
      </p>
    </div>
  </footer>
);

export default SiteFooter;

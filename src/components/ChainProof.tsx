import { ExternalLink } from 'lucide-react';
import TokenAvatar from './TokenAvatar';
import { formatPct } from '@/lib/raceMath';
import {
  explorerAddress,
  explorerTx,
  formatUsdc,
  shortAddress,
  type Race,
  type RaceProof,
} from '@/lib/derbyApi';

const fmtPrice = (v: number | undefined) =>
  v === undefined
    ? '—'
    : `$${v.toLocaleString('en-US', { maximumSignificantDigits: 6, minimumSignificantDigits: 3 })}`;

const TxLink = ({ sig, label }: { sig: string; label?: string }) => (
  <a
    href={explorerTx(sig)}
    target="_blank"
    rel="noopener noreferrer"
    className="inline-flex min-h-[32px] items-center gap-1 font-mono-num text-xs font-medium text-ink underline decoration-2 underline-offset-4"
  >
    {label ?? shortAddress(sig, 6)} <ExternalLink className="h-3 w-3" />
  </a>
);

/**
 * Chain proof for one race: the start and finish prices that decided it,
 * every bet transfer into the vault, and every payout transfer out.
 */
const ChainProof = ({ race, proof }: { race: Race; proof: RaceProof | null }) => {
  const pool = proof?.pool;
  const bets = proof?.bets ?? [];
  const payouts = proof?.payouts ?? [];

  return (
    <section className="ticket overflow-hidden" aria-labelledby="proof-title">
      <div className="border-b-2 border-ink bg-ink px-4 py-3 text-card">
        <h2 id="proof-title" className="text-lg font-extrabold uppercase tracking-wider">Chain proof</h2>
        <p className="text-xs text-card/70">Prices that decided the race, plus every transfer in and out.</p>
      </div>

      <div className="flex flex-col gap-5 p-4">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[320px] text-sm">
            <thead>
              <tr className="text-left text-xs font-bold uppercase tracking-widest text-muted-foreground">
                <th className="pb-2 font-bold">Horse</th>
                <th className="pb-2 text-right font-bold">Start</th>
                <th className="pb-2 text-right font-bold">Finish</th>
                <th className="pb-2 text-right font-bold">Move</th>
              </tr>
            </thead>
            <tbody>
              {race.horses.map((h, i) => {
                const result = race.results?.find((r) => r.address === h.address);
                return (
                  <tr key={h.address} className="border-t border-hairline">
                    <td className="py-2">
                      <span className="flex items-center gap-2">
                        <TokenAvatar horse={h} lane={i} size={24} />
                        <span className="font-bold">${h.symbol}</span>
                      </span>
                    </td>
                    <td className="py-2 text-right font-mono-num">{fmtPrice(race.start_prices?.[h.address])}</td>
                    <td className="py-2 text-right font-mono-num">{fmtPrice(race.end_prices?.[h.address])}</td>
                    <td className="py-2 text-right font-mono-num">{formatPct(result?.change)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">Prices: CoinGecko on-chain token prices (USD).</p>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            ['Pool', `${formatUsdc(pool?.total ?? race.total_pool ?? 0)}`],
            ['Bets', String(pool?.bets ?? bets.filter((b) => b.status !== 'rejected').length)],
            ['Payouts', String(payouts.filter((p) => p.status === 'sent').length)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border-2 border-ink bg-card px-2 py-2">
              <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{k}</p>
              <p className="font-mono-num text-lg font-medium">{v}</p>
            </div>
          ))}
        </div>

        {bets.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-extrabold uppercase tracking-wider">Bets into the vault</h3>
            <ul className="flex flex-col gap-1">
              {bets.map((b) => (
                <li key={b.signature} className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
                  <span>
                    <span className="font-mono-num">{b.wallet ? shortAddress(b.wallet) : '—'}</span> ·{' '}
                    <span className="font-mono-num font-medium">{formatUsdc(b.amount)}</span> on{' '}
                    <span className="font-bold">${race.horses[b.horse_index]?.symbol ?? '?'}</span>
                    <span className="text-muted-foreground"> · {b.status}</span>
                  </span>
                  <TxLink sig={b.signature} />
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <h3 className="mb-2 text-sm font-extrabold uppercase tracking-wider">Payouts from the vault</h3>
          {payouts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {bets.length === 0 ? 'Nobody bet on this race.' : race.bets_settled_at ? 'No payouts were owed.' : 'Settling…'}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {payouts.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
                  <span>
                    <span className="font-mono-num">{p.wallet ? shortAddress(p.wallet) : '—'}</span> ·{' '}
                    <span className="font-mono-num font-medium">{formatUsdc(p.amount)}</span>{' '}
                    <span className="text-muted-foreground">{p.kind === 'refund' ? 'refund' : 'winnings'}</span>
                  </span>
                  {p.status === 'sent' && p.signature ? (
                    <TxLink sig={p.signature} />
                  ) : (
                    <span className="text-xs font-bold text-muted-foreground">{p.status}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {proof?.vault && (
          <p className="text-xs text-muted-foreground">
            Custodial vault{' '}
            <a
              href={explorerAddress(proof.vault.vaultTokenAccount)}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono-num font-medium text-ink underline decoration-2 underline-offset-4"
            >
              {shortAddress(proof.vault.vault)}
            </a>{' '}
            on Solana {proof.vault.cluster}. Test Derby USDC has no real value.
          </p>
        )}
      </div>
    </section>
  );
};

export default ChainProof;

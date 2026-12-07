import { useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { Check, Copy, LogOut, Wallet } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { explorerAddress, shortAddress } from '@/lib/derbyApi';

const pill =
  'inline-flex min-h-[44px] items-center gap-1.5 rounded-full border-2 border-ink px-3.5 text-sm font-bold transition-transform duration-150 active:translate-y-px';

/** Themed wallet button: opens the adapter modal, then shows the address chip. */
const WalletButton = () => {
  const { publicKey, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const [copied, setCopied] = useState(false);

  if (!publicKey) {
    return (
      <button
        type="button"
        onClick={() => setVisible(true)}
        className={`${pill} bg-ink text-card shadow-pop-sm`}
      >
        <Wallet className="h-4 w-4" strokeWidth={2.5} />
        {connecting ? 'Connecting…' : 'Connect'}
      </button>
    );
  }

  const address = publicKey.toBase58();
  const copy = async () => {
    await navigator.clipboard?.writeText(address).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={`${pill} bg-card text-ink shadow-pop-sm`}>
        <span className="h-2.5 w-2.5 rounded-full bg-up" aria-hidden />
        <span className="font-mono-num">{shortAddress(address)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="rounded-xl border-2 border-ink bg-card p-1 shadow-pop">
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); copy(); }} className="min-h-[44px] gap-2 font-semibold">
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {copied ? 'Copied' : 'Copy address'}
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="min-h-[44px] gap-2 font-semibold">
          <a href={explorerAddress(address)} target="_blank" rel="noopener noreferrer">
            <Wallet className="h-4 w-4" /> View on explorer
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => disconnect()} className="min-h-[44px] gap-2 font-semibold text-down">
          <LogOut className="h-4 w-4" /> Disconnect
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default WalletButton;

# Chart Derby

A horse race every 7 minutes where every horse is a trending Solana token.
There are 2 minutes of betting, then a 5 minute race. The horse whose price
rises the most (in %) wins. Live prices come from CoinGecko.

Betting uses **test "Derby USDC" on Solana devnet**. It has no real value.

**Live app:** https://solderby.netlify.app · **Demo video:** https://youtu.be/MO3xZLxaWP8 · **Track:** Consumer Apps (CoinGecko x Superteam Long Tail hackathon)

All code in this repo was written during the hackathon (Dec 2026).

## Screenshots


| Live race | Bet slip | You called it | Official winner |
| --- | --- | --- | --- |
| ![race](docs/race.png) | ![bet](docs/bet.png) | ![finish](docs/finish.png) | ![tickets](docs/tickets.png) |

## How CoinGecko API is used

CoinGecko data runs the whole race. Every call is made from the server
function with the `COINGECKO_API_KEY` secret (header `x-cg-pro-api-key`); the
key never reaches the browser.

| Endpoint | What it does in Chart Derby |
| --- | --- |
| `GET /onchain/networks/solana/trending_pools?include=base_token` | Picks the 5 horses for each race: the base tokens of trending Solana pools. Stablecoins, SOL and offensive names are skipped, and pools with $50k+ liquidity and $25k+ 24h volume go first so races use tokens that actually move. |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Reads all 5 horses' USD prices in one call: the start snapshot at the gate, a sample every 15 seconds during the race, and the finish snapshot. Each horse's position is its % change since the start. |

Responses are cached for 10 seconds (memory + database) so many viewers never
multiply API calls. `GET /api/health` shows a live CoinGecko check. The app
footer shows "Data by CoinGecko" with a link to coingecko.com.

## How Solana is used

- **Wallet:** players connect Solflare on devnet.
- **Bets are real devnet transactions:** each bet is a Derby USDC
  `TransferChecked` from the player to the house vault plus a memo
  `derby:v1:<race>:<lane>`. The vault pays the network fee.
- **Faucet:** the vault mints 100 test Derby USDC per wallet per UTC day.
- **Payouts and refunds** are vault transfers with a memo
  `derby:payout:<key>`, sent automatically after each race.
- **Chain proof:** every race page lists the start and finish prices plus every
  bet and payout transaction with Solana Explorer links.

## Setup

1. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` (the live app uses
   `https://vonuxrqldetpcrkyeari.supabase.co`) and `VITE_REACT_APP_SOLANA_RPC_URL`
   (public devnet RPC).
2. In Supabase, run the migrations in `supabase/migrations` in order, deploy
   `supabase/functions/chart-derby` with JWT verification off, and add the
   server secrets below. The tick schedule migration calls your project's
   function URL every 15 seconds.
3. `npm install && npm run dev`.

The `contracts/` folder holds an early on-chain betting program that was
never deployed. The live app does not use it.

---

---

## How betting works (custodial, please read)

Betting has **no on-chain program**. It is **custodial**: while a race is
open, your stake sits in a wallet that the Chart Derby server controls.

1. **Bet.** Your wallet (Solflare or any Wallet Standard wallet) signs one
   Derby USDC transfer to the house vault, with a memo `derby:v1:<race>:<lane>`.
   The vault pays the network fee, so you never need SOL.
2. **Record.** The server reads that transfer back from the chain and records
   the bet. Bets are only ever recorded from confirmed on-chain transfers. A
   background scan also picks up transfers made from a tab that was closed
   before it finished.
3. **Settle.** When the race ends, the server splits the pool:
   - No house fee. Winners share 100% of the pool.
   - Payouts are pro rata: `your stake × total pool ÷ stake on winning horses`,
     rounded down to the smallest unit. Any rounding dust stays in the vault.
   - If horses tie for first, they all count as winners and split the pool.
   - Everyone gets a full refund if the race is cancelled or nobody backed
     the winner.
   - Bets that land after the gate closes, go over the limit, or don't name a
     valid race are refunded automatically.
4. **Pay.** The vault sends payouts and refunds automatically within a minute
   or so. There is no claim button. Every payout is recorded once with its
   transaction signature, so it can't be paid twice.

### What "custodial" means for you

- **You are trusting the operator.** Unlike a program-held escrow, nothing on
  chain forces the vault to pay. Whoever holds `VAULT_SECRET_KEY` could, in
  principle, move the funds.
- **You can audit it.** Each race page has a **Chain proof** section showing
  the start and finish prices that decided the race, every bet transfer into
  the vault, and every payout transfer out, with Solana Explorer links. The
  vault address is public, so anyone can check its full history.
- **Prices come from CoinGecko, not an on-chain oracle.** The recorded start
  and finish prices are the server's CoinGecko snapshots.
- **Devnet only.** Derby USDC is a test token minted by the vault. Don't send
  real assets to the vault.

### Limits

| Rule | Value |
| --- | --- |
| Stake per bet | 1 to 100 Derby USDC |
| Max per wallet per race | 100 Derby USDC |
| Betting closes | 3 seconds before the gate |
| Faucet | 100 Derby USDC per wallet per UTC day |
| House fee | 0% |

---

## Architecture

- **Frontend:** React + Vite + Tailwind, `@solana/wallet-adapter` on devnet.
- **Server:** Supabase Edge Function `chart-derby`
  (`index.ts`, `background.ts`, `readModels.ts`).
  - `GET /api/state`, `/api/races`, `/api/races/:id` (includes the chain proof)
  - `GET /api/config`, `/api/stats`, `/api/leaderboard`, `/api/me?wallet=`
  - `POST /api/faucet`, `/api/bets/build`, `/api/bets/submit`, `/api/bets/confirm`
  - `POST /api/tick` (protected): advances races, then scans deposits, settles,
    and sends payouts. `pg_cron` calls it every 15 seconds.
- **Database:** `derby_races`, `derby_price_samples`, `derby_bets`,
  `derby_payouts`, `derby_faucet_claims`. Row Level Security is on with no
  public policies; only the server function reads or writes.
- **Derby USDC mint:** derived from the vault address
  (`createWithSeed(vault, "derby-usdc-v1", TokenProgram)`), 6 decimals, with the
  vault as mint authority. It is created automatically on first use.

## Frontend features

The site reads one setting, `VITE_SUPABASE_URL`, and calls
`<VITE_SUPABASE_URL>/functions/v1/chart-derby/api`. It is baked in at build
time, so republish after changing it.

- **Race graphics (CSS and SVG only).** Horses are transparent SVG drawn
  straight on the track, with jockey silks in the lane color (red, blue,
  yellow, green, purple). The saddle cloth shows the token logo in a ring of
  the lane color, plus the lane number.
  - Two-frame leg cycle, a slight bob and dust puffs. Stride speed scales with
    the price gain since the previous sample. Horses in the red run slower.
  - The leader gets a soft gold glow and a crown. A gain of 1% or more between
    samples plays a short speed-trail streak.
  - Checkered finish line, faint `+1%` `+2%` `+3%` markers (decorative),
    lane numbers on the left, and a name pill that is green when up and red
    when down.
  - Everything animates with `transform` and `opacity` only, and is turned
    off under `prefers-reduced-motion`.
- **Photo finish.** The result screen freezes the winner at the line with a
  camera flash and a confetti burst, plus the big token logo and final %.
- **Leaderboard** (`/leaderboard`): top players today (UTC) and all time, from
  `GET /api/leaderboard?range=today|all`.
- **Stats strip:** races run, bets, USDC wagered and players, from
  `GET /api/stats`.
- **Share card:** when a ticket you hold flips to "Won", a card with the
  token, final %, stake and payout opens with Share (native share sheet) and
  Copy. Any won ticket in **Your tickets** has a share button too. Wins that
  were already settled before you opened the page don't pop up.
- **Your tickets and balance:** `GET /api/me?wallet=`.

## Server secrets

| Secret | Purpose |
| --- | --- |
| `COINGECKO_API_KEY` | CoinGecko Pro API |
| `VAULT_SECRET_KEY` | Vault keypair (base58 or JSON byte array). Never commit it. |
| `TICK_SECRET` | Optional: lets an outside scheduler call `/api/tick` |
| `SOLANA_RPC_URL` | Optional devnet RPC (defaults to the public devnet endpoint) |

When the vault drops below 0.5 SOL, the server asks the devnet faucet for 1 SOL,
at most once every 10 minutes. Public devnet airdrops are often rate limited. If
payouts pause with "vault is out of SOL", send devnet SOL to the vault address
shown on any race's Chain proof.

For fun only. Not financial advice.

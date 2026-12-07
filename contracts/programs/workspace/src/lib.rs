use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("9nTpMhnnpPa6WJcz9Qr7owjgT5oh1LLDo9KEaA3tEuF9");

pub const RESOLVER: Pubkey =
    anchor_lang::solana_program::pubkey!("BJfqSqKPC4D5Eq8zFudWZD6TTtATMd8jvPH7eG5PV2G2");

pub const MAX_HORSES: usize = 5;
pub const MIN_BET: u64 = 1_000_000;
pub const MAX_BET: u64 = 100_000_000;

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_SETTLED: u8 = 1;
pub const STATUS_CANCELLED: u8 = 2;

#[program]
pub mod workspace {
    use super::*;

    pub fn initialize_config(ctx: Context<InitializeConfig>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.bump = ctx.bumps.config;
        config.authority = ctx.accounts.authority.key();
        config.is_active = true;
        config.is_paused = false;
        config.version = 1;
        config.resolver = RESOLVER;
        Ok(())
    }

    pub fn create_race(
        ctx: Context<CreateRace>,
        race_id: u64,
        horse_count: u8,
        lock_ts: i64,
        end_ts: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            horse_count >= 2 && (horse_count as usize) <= MAX_HORSES,
            ErrorCode::InvalidHorseCount
        );
        require!(lock_ts > now, ErrorCode::InvalidTimes);
        require!(lock_ts < end_ts, ErrorCode::InvalidTimes);

        let race_key = ctx.accounts.race.key();
        let mint_key = ctx.accounts.mint.key();
        let vault_key = ctx.accounts.vault.key();

        let race = &mut ctx.accounts.race;
        race.race_id = race_id;
        race.resolver = RESOLVER;
        race.mint = mint_key;
        race.vault = vault_key;
        race.horse_count = horse_count;
        race.lock_ts = lock_ts;
        race.end_ts = end_ts;
        race.status = STATUS_OPEN;
        race.winner_index = 0;
        race.start_prices = [0; MAX_HORSES];
        race.end_prices = [0; MAX_HORSES];
        race.horse_pools = [0; MAX_HORSES];
        race.total_pool = 0;
        race.winning_pool = 0;
        race.winners_mask = 0;
        race.bump = ctx.bumps.race;
        race.vault_bump = ctx.bumps.vault;

        emit!(RaceCreated {
            race: race_key,
            race_id,
            mint: mint_key,
            vault: vault_key,
            horse_count,
            lock_ts,
            end_ts,
        });
        Ok(())
    }

    pub fn place_bet(
        ctx: Context<PlaceBet>,
        race_id: u64,
        horse_index: u8,
        amount: u64,
    ) -> Result<()> {
        let race = &ctx.accounts.race;
        let race_key = race.key();
        let bettor_key = ctx.accounts.bettor.key();
        let now = Clock::get()?.unix_timestamp;

        require!(race.race_id == race_id, ErrorCode::InvalidParameter);
        require!(race.status == STATUS_OPEN, ErrorCode::RaceNotOpen);
        require!(now < race.lock_ts, ErrorCode::BettingClosed);
        require!(horse_index < race.horse_count, ErrorCode::InvalidHorseIndex);
        require!(
            (MIN_BET..=MAX_BET).contains(&amount),
            ErrorCode::InvalidAmount
        );
        require!(
            ctx.accounts.bettor_token.key() != ctx.accounts.vault.key(),
            ErrorCode::InvalidParameter
        );

        let idx = horse_index as usize;
        let is_new_bet = ctx.accounts.bet.race == Pubkey::default();
        let existing = if is_new_bet { 0 } else { ctx.accounts.bet.amount };
        let new_bet_amount = existing
            .checked_add(amount)
            .ok_or(ErrorCode::MathOverflow)?;
        require!(new_bet_amount <= MAX_BET, ErrorCode::BetLimitExceeded);
        let new_pool = race.horse_pools[idx]
            .checked_add(amount)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_total = race
            .total_pool
            .checked_add(amount)
            .ok_or(ErrorCode::MathOverflow)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.bettor_token.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.bettor.to_account_info(),
                },
            ),
            amount,
        )?;

        let bet = &mut ctx.accounts.bet;
        if is_new_bet {
            bet.race = race_key;
            bet.bettor = bettor_key;
            bet.horse_index = horse_index;
            bet.claimed = false;
            bet.bump = ctx.bumps.bet;
        }
        bet.amount = new_bet_amount;

        let race = &mut ctx.accounts.race;
        race.horse_pools[idx] = new_pool;
        race.total_pool = new_total;

        emit!(BetPlaced {
            race: race_key,
            race_id,
            bettor: bettor_key,
            horse_index,
            amount,
            bet_total: new_bet_amount,
            horse_pool: new_pool,
            total_pool: new_total,
        });
        Ok(())
    }

    pub fn settle_race(
        ctx: Context<ResolveRace>,
        race_id: u64,
        winner_index: u8,
        tied_mask: u8,
        start_prices: [u64; 5],
        end_prices: [u64; 5],
    ) -> Result<()> {
        let race = &ctx.accounts.race;
        let race_key = race.key();
        let now = Clock::get()?.unix_timestamp;

        require!(race.race_id == race_id, ErrorCode::InvalidParameter);
        require!(race.status == STATUS_OPEN, ErrorCode::RaceNotOpen);
        require!(now >= race.end_ts, ErrorCode::RaceNotEnded);
        require!(winner_index < race.horse_count, ErrorCode::InvalidHorseIndex);
        require!(
            tied_mask & (1u8 << winner_index) != 0,
            ErrorCode::InvalidTiedMask
        );
        require!(
            (tied_mask as u32) >> race.horse_count == 0,
            ErrorCode::InvalidTiedMask
        );

        let mut winning_pool: u64 = 0;
        for i in 0..(race.horse_count as usize) {
            if tied_mask & (1u8 << i) != 0 {
                winning_pool = winning_pool
                    .checked_add(race.horse_pools[i])
                    .ok_or(ErrorCode::MathOverflow)?;
            }
        }
        let total_pool = race.total_pool;

        let race = &mut ctx.accounts.race;
        race.winner_index = winner_index;
        race.winners_mask = tied_mask;
        race.winning_pool = winning_pool;
        race.start_prices = start_prices;
        race.end_prices = end_prices;
        race.status = STATUS_SETTLED;

        emit!(RaceSettled {
            race: race_key,
            race_id,
            winner_index,
            winners_mask: tied_mask,
            winning_pool,
            total_pool,
            start_prices,
            end_prices,
        });
        Ok(())
    }

    pub fn cancel_race(ctx: Context<ResolveRace>, race_id: u64) -> Result<()> {
        let race_key = ctx.accounts.race.key();
        require!(
            ctx.accounts.race.race_id == race_id,
            ErrorCode::InvalidParameter
        );
        require!(
            ctx.accounts.race.status == STATUS_OPEN,
            ErrorCode::RaceNotOpen
        );

        let race = &mut ctx.accounts.race;
        race.status = STATUS_CANCELLED;

        emit!(RaceCancelled {
            race: race_key,
            race_id,
        });
        Ok(())
    }

    pub fn claim(ctx: Context<Claim>, race_id: u64, horse_index: u8) -> Result<()> {
        let race = &ctx.accounts.race;
        let race_key = race.key();
        let bettor_key = ctx.accounts.bettor.key();
        let bet_amount = ctx.accounts.bet.amount;

        require!(race.race_id == race_id, ErrorCode::InvalidParameter);
        require!(!ctx.accounts.bet.claimed, ErrorCode::AlreadyClaimed);
        require!(
            ctx.accounts.bettor_token.key() != ctx.accounts.vault.key(),
            ErrorCode::InvalidParameter
        );

        let payout: u64 = match race.status {
            STATUS_CANCELLED => bet_amount,
            STATUS_SETTLED => {
                if race.winning_pool == 0 {
                    bet_amount
                } else if race.winners_mask & (1u8 << horse_index) != 0 {
                    let scaled = (bet_amount as u128)
                        .checked_mul(race.total_pool as u128)
                        .ok_or(ErrorCode::MathOverflow)?
                        .checked_div(race.winning_pool as u128)
                        .ok_or(ErrorCode::MathOverflow)?;
                    u64::try_from(scaled).map_err(|_| ErrorCode::MathOverflow)?
                } else {
                    return err!(ErrorCode::NothingToClaim);
                }
            }
            _ => return err!(ErrorCode::RaceNotFinished),
        };

        let race_id_bytes = race_id.to_le_bytes();
        let bump_arr = [race.bump];
        let seeds: &[&[u8]] = &[b"race", &race_id_bytes, &bump_arr];
        let signer_seeds: &[&[&[u8]]] = &[seeds];

        ctx.accounts.bet.claimed = true;

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.bettor_token.to_account_info(),
                    authority: ctx.accounts.race.to_account_info(),
                },
                signer_seeds,
            ),
            payout,
        )?;

        emit!(Claimed {
            race: race_key,
            race_id,
            bettor: bettor_key,
            horse_index,
            payout,
        });
        Ok(())
    }
}

#[account]
pub struct Config {
    pub bump: u8,
    pub authority: Pubkey,
    pub is_active: bool,
    pub is_paused: bool,
    pub version: u8,
    pub resolver: Pubkey,
}

impl Config {
    pub const LEN: usize = 1 + 32 + 1 + 1 + 1 + 32;
}

#[account]
pub struct Race {
    pub race_id: u64,
    pub resolver: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub horse_count: u8,
    pub lock_ts: i64,
    pub end_ts: i64,
    pub status: u8,
    pub winner_index: u8,
    pub start_prices: [u64; 5],
    pub end_prices: [u64; 5],
    pub horse_pools: [u64; 5],
    pub total_pool: u64,
    pub winning_pool: u64,
    pub winners_mask: u8,
    pub bump: u8,
    pub vault_bump: u8,
}

impl Race {
    pub const LEN: usize =
        8 + 32 + 32 + 32 + 1 + 8 + 8 + 1 + 1 + (8 * 5) + (8 * 5) + (8 * 5) + 8 + 8 + 1 + 1 + 1;
}

#[account]
pub struct Bet {
    pub race: Pubkey,
    pub bettor: Pubkey,
    pub horse_index: u8,
    pub amount: u64,
    pub claimed: bool,
    pub bump: u8,
}

impl Bet {
    pub const LEN: usize = 32 + 32 + 1 + 8 + 1 + 1;
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(
        init,
        seeds = [b"config", authority.key().as_ref()],
        bump,
        payer = authority,
        space = 8 + Config::LEN
    )]
    pub config: Account<'info, Config>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct CreateRace<'info> {
    #[account(
        init,
        seeds = [b"race", race_id.to_le_bytes().as_ref()],
        bump,
        payer = resolver,
        space = 8 + Race::LEN
    )]
    pub race: Account<'info, Race>,

    #[account(
        init,
        seeds = [b"vault", race.key().as_ref()],
        bump,
        payer = resolver,
        token::mint = mint,
        token::authority = race
    )]
    pub vault: Account<'info, TokenAccount>,

    pub mint: Account<'info, Mint>,

    #[account(mut, address = RESOLVER @ ErrorCode::Unauthorized)]
    pub resolver: Signer<'info>,

    pub token_program: Program<'info, Token>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(race_id: u64, horse_index: u8)]
pub struct PlaceBet<'info> {
    #[account(
        mut,
        seeds = [b"race", race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,

    #[account(
        mut,
        seeds = [b"vault", race.key().as_ref()],
        bump = race.vault_bump
    )]
    pub vault: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        seeds = [b"bet", race.key().as_ref(), bettor.key().as_ref(), &[horse_index]],
        bump,
        payer = bettor,
        space = 8 + Bet::LEN
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        constraint = bettor_token.mint == race.mint @ ErrorCode::InvalidMint,
        constraint = bettor_token.owner == bettor.key() @ ErrorCode::InvalidOwner
    )]
    pub bettor_token: Account<'info, TokenAccount>,

    #[account(mut)]
    pub bettor: Signer<'info>,

    pub token_program: Program<'info, Token>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct ResolveRace<'info> {
    #[account(
        mut,
        seeds = [b"race", race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,

    #[account(address = RESOLVER @ ErrorCode::Unauthorized)]
    pub resolver: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(race_id: u64, horse_index: u8)]
pub struct Claim<'info> {
    #[account(
        seeds = [b"race", race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,

    #[account(
        mut,
        seeds = [b"vault", race.key().as_ref()],
        bump = race.vault_bump
    )]
    pub vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"bet", race.key().as_ref(), bettor.key().as_ref(), &[horse_index]],
        bump = bet.bump
    )]
    pub bet: Account<'info, Bet>,

    #[account(
        mut,
        constraint = bettor_token.mint == race.mint @ ErrorCode::InvalidMint,
        constraint = bettor_token.owner == bettor.key() @ ErrorCode::InvalidOwner
    )]
    pub bettor_token: Account<'info, TokenAccount>,

    pub bettor: Signer<'info>,

    pub token_program: Program<'info, Token>,
}

#[event]
pub struct RaceCreated {
    pub race: Pubkey,
    pub race_id: u64,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub horse_count: u8,
    pub lock_ts: i64,
    pub end_ts: i64,
}

#[event]
pub struct BetPlaced {
    pub race: Pubkey,
    pub race_id: u64,
    pub bettor: Pubkey,
    pub horse_index: u8,
    pub amount: u64,
    pub bet_total: u64,
    pub horse_pool: u64,
    pub total_pool: u64,
}

#[event]
pub struct RaceSettled {
    pub race: Pubkey,
    pub race_id: u64,
    pub winner_index: u8,
    pub winners_mask: u8,
    pub winning_pool: u64,
    pub total_pool: u64,
    pub start_prices: [u64; 5],
    pub end_prices: [u64; 5],
}

#[event]
pub struct RaceCancelled {
    pub race: Pubkey,
    pub race_id: u64,
}

#[event]
pub struct Claimed {
    pub race: Pubkey,
    pub race_id: u64,
    pub bettor: Pubkey,
    pub horse_index: u8,
    pub payout: u64,
}

#[error_code]
pub enum ErrorCode {
    #[msg("Math overflow occurred")]
    MathOverflow,
    #[msg("Unauthorized access")]
    Unauthorized,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Invalid parameter")]
    InvalidParameter,
    #[msg("Horse count must be between 2 and 5")]
    InvalidHorseCount,
    #[msg("Invalid race timestamps")]
    InvalidTimes,
    #[msg("Race is not open")]
    RaceNotOpen,
    #[msg("Betting is closed")]
    BettingClosed,
    #[msg("Invalid horse index")]
    InvalidHorseIndex,
    #[msg("Bet limit exceeded")]
    BetLimitExceeded,
    #[msg("Invalid mint")]
    InvalidMint,
    #[msg("Invalid token account owner")]
    InvalidOwner,
    #[msg("Race has not ended yet")]
    RaceNotEnded,
    #[msg("Invalid tied mask")]
    InvalidTiedMask,
    #[msg("Bet already claimed")]
    AlreadyClaimed,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Race is not finished")]
    RaceNotFinished,
}

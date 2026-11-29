//! Adapted from 0xnurda/vault-dev, commit 26ac3a6, raydium.rs.
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::memo::Memo;
use anchor_spl::token::{self, Approve, Revoke, Token, TokenAccount};
use anchor_spl::token_2022::Token2022;
use raydium_clmm_cpi::{cpi, states::{PersonalPositionState, PoolState}};
use crate::{SwapStrategy, VaultError, VaultState};

#[derive(Accounts)]
pub struct VaultOpenPosition<'info> {
    /// Админ платит ренту за NFT позиции и служебные аккаунты Raydium
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        has_one = admin @ VaultError::Unauthorized,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        seeds = [b"strategy", vault_state.key().as_ref()],
        bump = swap_strategy.bump,
        constraint = swap_strategy.vault == vault_state.key()
            @ VaultError::InvalidSwapAccount,
    )]
    pub swap_strategy: Box<Account<'info, SwapStrategy>>,

    #[account(
        mut,
        address = vault_state.vault_token_account,
        token::mint = vault_state.token_mint,
        token::authority = vault_state,
    )]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = swap_strategy.second_account,
        token::mint = swap_strategy.second_mint,
        token::authority = vault_state,
    )]
    pub vault_token_account_b: Box<Account<'info, TokenAccount>>,

    // ─── Raydium CLMM ───────────────────────────────────────────────────────
    #[account(mut, address = swap_strategy.pool)]
    pub pool_state: AccountLoader<'info, PoolState>,

    /// Новый mint NFT позиции (свежий keypair с клиента)
    #[account(mut)]
    pub position_nft_mint: Signer<'info>,

    /// CHECK: ATA vault PDA для NFT позиции (Token-2022), создаёт Raydium
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,

    /// CHECK: personal_position PDA, создаёт Raydium
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,

    /// CHECK: tick array нижней границы, Raydium создаёт при необходимости
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,

    /// CHECK: tick array верхней границы, Raydium создаёт при необходимости
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,

    /// CHECK: хранилище пула token_0, Raydium сверяет с pool_state
    #[account(mut)]
    pub token_vault_0: UncheckedAccount<'info>,

    /// CHECK: хранилище пула token_1, Raydium сверяет с pool_state
    #[account(mut)]
    pub token_vault_1: UncheckedAccount<'info>,

    /// CHECK: mint token_0 пула
    pub vault_0_mint: UncheckedAccount<'info>,

    /// CHECK: mint token_1 пула
    pub vault_1_mint: UncheckedAccount<'info>,

    /// CHECK: адрес программы Raydium CLMM
    #[account(address = raydium_clmm_cpi::id())]
    pub clmm_program: UncheckedAccount<'info>,

    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program_2022: Program<'info, Token2022>,
    // remaining_accounts: tick_array_bitmap_extension (если диапазон далеко от текущей цены)
}

/// Открыть позицию в диапазоне [tick_lower, tick_upper].
/// Ликвидность считает сам Raydium от `amount_0_max` (base_0 = true) или `amount_1_max` (base_0 = false).
/// `amount_0_max` / `amount_1_max` — сколько максимум токенов пула token_0 / token_1 можно потратить.
pub fn open_position<'a, 'b, 'c: 'info, 'info>(
    ctx: Context<'a, 'b, 'c, 'info, VaultOpenPosition<'info>>,
    tick_lower_index: i32,
    tick_upper_index: i32,
    tick_array_lower_start_index: i32,
    tick_array_upper_start_index: i32,
    amount_0_max: u64,
    amount_1_max: u64,
    base_0: bool,
) -> Result<()> {
    require!(tick_lower_index < tick_upper_index, VaultError::InvalidTickRange);
    require!(amount_0_max > 0 || amount_1_max > 0, VaultError::ZeroAmount);

    let vault = &ctx.accounts.vault_state;
    require!(vault.position_nft_mint == Pubkey::default(), VaultError::PositionAlreadyOpen);

    require!(!vault.paused, VaultError::VaultPaused);
    {
        let pool = ctx.accounts.pool_state.load()?;
        let mint_a = pool.token_mint_0;
        let mint_b = pool.token_mint_1;
        require_keys_eq!(mint_a, vault.token_mint, VaultError::InvalidSwapPool);
        require_keys_eq!(
            mint_b, ctx.accounts.swap_strategy.second_mint,
            VaultError::InvalidSwapPool
        );
    }
    let account_0 = &ctx.accounts.vault_token_account;
    let account_1 = &ctx.accounts.vault_token_account_b;
    require!(
        amount_0_max <= account_0.amount && amount_1_max <= account_1.amount,
        VaultError::InsufficientLiquidity
    );

    let mint = vault.token_mint;
    let bump = [vault.bump];
    let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &bump];
    let signer = &[seeds];
    for (account, amount) in [(account_0, amount_0_max), (account_1, amount_1_max)] {
        token::approve(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Approve {
                    to: account.to_account_info(),
                    delegate: ctx.accounts.admin.to_account_info(),
                    authority: ctx.accounts.vault_state.to_account_info(),
                },
                signer,
            ),
            amount,
        )?;
    }

    let cpi_accounts = cpi::accounts::OpenPositionWithToken22Nft {
        payer: ctx.accounts.admin.to_account_info(),
        position_nft_owner: ctx.accounts.vault_state.to_account_info(), // NFT принадлежит vault PDA
        position_nft_mint: ctx.accounts.position_nft_mint.to_account_info(),
        position_nft_account: ctx.accounts.position_nft_account.to_account_info(),
        pool_state: ctx.accounts.pool_state.to_account_info(),
        protocol_position: ctx.accounts.personal_position.to_account_info(), // устаревшее поле Raydium
        tick_array_lower: ctx.accounts.tick_array_lower.to_account_info(),
        tick_array_upper: ctx.accounts.tick_array_upper.to_account_info(),
        personal_position: ctx.accounts.personal_position.to_account_info(),
        token_account_0: account_0.to_account_info(),
        token_account_1: account_1.to_account_info(),
        token_vault_0: ctx.accounts.token_vault_0.to_account_info(),
        token_vault_1: ctx.accounts.token_vault_1.to_account_info(),
        rent: ctx.accounts.rent.to_account_info(),
        system_program: ctx.accounts.system_program.to_account_info(),
        token_program: ctx.accounts.token_program.to_account_info(),
        associated_token_program: ctx.accounts.associated_token_program.to_account_info(),
        token_program_2022: ctx.accounts.token_program_2022.to_account_info(),
        vault_0_mint: ctx.accounts.vault_0_mint.to_account_info(),
        vault_1_mint: ctx.accounts.vault_1_mint.to_account_info(),
    };
    let cpi_ctx = CpiContext::new(ctx.accounts.clmm_program.to_account_info(), cpi_accounts)
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());

    cpi::open_position_with_token22_nft(
        cpi_ctx,
        tick_lower_index,
        tick_upper_index,
        tick_array_lower_start_index,
        tick_array_upper_start_index,
        0, // ликвидность посчитает Raydium из base-суммы
        amount_0_max,
        amount_1_max,
        false, // без metaplex-метаданных
        Some(base_0),
    )?;

    // Забираем у админа разрешение: остаток лимита не должен висеть
    for account in [account_0, account_1] {
        token::revoke(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Revoke {
                source: account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            signer,
        ))?;
    }

    let vault = &mut ctx.accounts.vault_state;
    vault.position_nft_mint = ctx.accounts.position_nft_mint.key();
    vault.swap_active = true;

    msg!(
        "Position opened: ticks [{}, {}], nft={}",
        tick_lower_index,
        tick_upper_index,
        vault.position_nft_mint
    );
    Ok(())
}

#[derive(Accounts)]
pub struct VaultPosition<'info> {
    /// mut: при close_position админу возвращается рента, которую он платил в open_position
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        has_one = admin @ VaultError::Unauthorized,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        seeds = [b"strategy", vault_state.key().as_ref()],
        bump = swap_strategy.bump,
        constraint = swap_strategy.vault == vault_state.key()
            @ VaultError::InvalidSwapAccount,
    )]
    pub swap_strategy: Box<Account<'info, SwapStrategy>>,

    #[account(
        mut,
        address = vault_state.vault_token_account,
        token::mint = vault_state.token_mint,
        token::authority = vault_state,
    )]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = swap_strategy.second_account,
        token::mint = swap_strategy.second_mint,
        token::authority = vault_state,
    )]
    pub vault_token_account_b: Box<Account<'info, TokenAccount>>,

    // ─── Raydium CLMM ───────────────────────────────────────────────────────
    #[account(mut, address = swap_strategy.pool)]
    pub pool_state: AccountLoader<'info, PoolState>,

    /// CHECK: NFT позиции, должен совпадать с vault_state.position_nft_mint
    #[account(mut, address = vault_state.position_nft_mint @ VaultError::NoOpenPosition)]
    pub position_nft_mint: UncheckedAccount<'info>,

    /// CHECK: ATA vault PDA с NFT позиции, Raydium проверяет mint и владельца
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,

    #[account(
        mut,
        constraint = personal_position.pool_id == pool_state.key() @ VaultError::InvalidSwapPool,
        constraint = personal_position.nft_mint == vault_state.position_nft_mint @ VaultError::NoOpenPosition,
    )]
    pub personal_position: Box<Account<'info, PersonalPositionState>>,

    /// CHECK: хранилище пула token_0, Raydium сверяет с pool_state
    #[account(mut)]
    pub token_vault_0: UncheckedAccount<'info>,

    /// CHECK: хранилище пула token_1, Raydium сверяет с pool_state
    #[account(mut)]
    pub token_vault_1: UncheckedAccount<'info>,

    /// CHECK: tick array нижней границы позиции
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,

    /// CHECK: tick array верхней границы позиции
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,

    /// CHECK: mint token_0 пула
    pub vault_0_mint: UncheckedAccount<'info>,

    /// CHECK: mint token_1 пула
    pub vault_1_mint: UncheckedAccount<'info>,

    /// CHECK: адрес программы Raydium CLMM
    #[account(address = raydium_clmm_cpi::id())]
    pub clmm_program: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    pub memo_program: Program<'info, Memo>,
    pub system_program: Program<'info, System>,
}

/// CPI decrease_liquidity_v2: вывести `liquidity` из позиции + все накопленные комиссии.
/// liquidity = 0 → только комиссии.
fn decrease_liquidity<'info>(
    accounts: &VaultPosition<'info>,
    remaining: &[AccountInfo<'info>],
    liquidity: u128,
    amount_0_min: u64,
    amount_1_min: u64,
) -> Result<()> {
    let recipient_0 = accounts.vault_token_account.to_account_info();
    let recipient_1 = accounts.vault_token_account_b.to_account_info();

    let cpi_accounts = cpi::accounts::DecreaseLiquidityV2 {
        nft_owner: accounts.vault_state.to_account_info(),
        nft_account: accounts.position_nft_account.to_account_info(),
        personal_position: accounts.personal_position.to_account_info(),
        pool_state: accounts.pool_state.to_account_info(),
        protocol_position: accounts.personal_position.to_account_info(), // устаревшее поле Raydium
        token_vault_0: accounts.token_vault_0.to_account_info(),
        token_vault_1: accounts.token_vault_1.to_account_info(),
        tick_array_lower: accounts.tick_array_lower.to_account_info(),
        tick_array_upper: accounts.tick_array_upper.to_account_info(),
        recipient_token_account_0: recipient_0,
        recipient_token_account_1: recipient_1,
        token_program: accounts.token_program.to_account_info(),
        token_program_2022: accounts.token_program_2022.to_account_info(),
        memo_program: accounts.memo_program.to_account_info(),
        vault_0_mint: accounts.vault_0_mint.to_account_info(),
        vault_1_mint: accounts.vault_1_mint.to_account_info(),
    };
    let mint = accounts.vault_state.token_mint;
    let bump = [accounts.vault_state.bump];
    let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &bump];
    let signer = &[seeds];
    let cpi_ctx = CpiContext::new_with_signer(accounts.clmm_program.to_account_info(), cpi_accounts, signer)
        .with_remaining_accounts(remaining.to_vec());

    cpi::decrease_liquidity_v2(cpi_ctx, liquidity, amount_0_min, amount_1_min)
}

/// Забрать комиссии позиции в vault, ликвидность остаётся в пуле.
pub fn collect_fees<'a, 'b, 'c: 'info, 'info>(
    ctx: Context<'a, 'b, 'c, 'info, VaultPosition<'info>>,
) -> Result<()> {
    collect_position_fees(ctx.accounts, ctx.remaining_accounts)
}

fn collect_position_fees<'info>(
    accounts: &mut VaultPosition<'info>,
    remaining: &[AccountInfo<'info>],
) -> Result<()> {
    let before_a = accounts.vault_token_account.amount;
    let before_b = accounts.vault_token_account_b.amount;

    decrease_liquidity(accounts, remaining, 0, 0, 0)?;
    accounts.vault_token_account.reload()?;
    accounts.vault_token_account_b.reload()?;

    let fee_a = accounts.vault_token_account.amount
        .checked_sub(before_a).ok_or(VaultError::MathOverflow)?;
    let fee_b = accounts.vault_token_account_b.amount
        .checked_sub(before_b).ok_or(VaultError::MathOverflow)?;
    let vault = &mut accounts.vault_state;
    vault.fees_collected_a = vault.fees_collected_a
        .checked_add(fee_a).ok_or(VaultError::MathOverflow)?;
    vault.fees_collected_b = vault.fees_collected_b
        .checked_add(fee_b).ok_or(VaultError::MathOverflow)?;
    msg!("Fees collected: mint_a={}, mint_b={}", fee_a, fee_b);
    Ok(())
}

/// Вывести всю ликвидность и комиссии, сжечь NFT и закрыть позицию.
/// `amount_0_min` / `amount_1_min` — защита от проскальзывания при выводе.
pub fn close_position<'a, 'b, 'c: 'info, 'info>(
    ctx: Context<'a, 'b, 'c, 'info, VaultPosition<'info>>,
    amount_0_min: u64,
    amount_1_min: u64,
) -> Result<()> {
    let liquidity = ctx.accounts.personal_position.liquidity;
    collect_position_fees(ctx.accounts, ctx.remaining_accounts)?;
    // Даже при нулевой ликвидности вызываем decrease: он заберёт остаток комиссий
    decrease_liquidity(&ctx.accounts, ctx.remaining_accounts, liquidity, amount_0_min, amount_1_min)?;

    let close_accounts = cpi::accounts::ClosePosition {
        nft_owner: ctx.accounts.vault_state.to_account_info(), // сюда вернётся рента personal_position
        position_nft_mint: ctx.accounts.position_nft_mint.to_account_info(),
        position_nft_account: ctx.accounts.position_nft_account.to_account_info(),
        personal_position: ctx.accounts.personal_position.to_account_info(),
        system_program: ctx.accounts.system_program.to_account_info(),
        // NFT позиции — Token-2022. В CPI-структуре поле типизировано как Token, но это просто
        // AccountInfo: Raydium сам сверяет программу с mint NFT (mint::token_program)
        token_program: ctx.accounts.token_program_2022.to_account_info(),
    };
    let mint = ctx.accounts.vault_state.token_mint;
    let bump = [ctx.accounts.vault_state.bump];
    let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &bump];
    let signer = &[seeds];
    let lamports_before_close = ctx.accounts.vault_state.to_account_info().lamports();
    cpi::close_position(CpiContext::new_with_signer(
        ctx.accounts.clmm_program.to_account_info(),
        close_accounts,
        signer,
    ))?;

    ctx.accounts.vault_state.position_nft_mint = Pubkey::default();

    // Raydium вернул ренту personal_position и NFT-аккаунта на vault PDA (nft_owner).
    // Платил её админ в open_position → отдаём ему всё сверх минимума для vault_state.
    // Списывать лампорты можно напрямую: vault_state принадлежит нашей программе.
    let vault_info = ctx.accounts.vault_state.to_account_info();
    let extra = vault_info.lamports().saturating_sub(lamports_before_close);
    if extra > 0 {
        **vault_info.try_borrow_mut_lamports()? -= extra;
        **ctx.accounts.admin.to_account_info().try_borrow_mut_lamports()? += extra;
    }

    ctx.accounts.vault_token_account.reload()?;
    ctx.accounts.vault_token_account_b.reload()?;
    let vault = &mut ctx.accounts.vault_state;
    vault.total_tokens = ctx.accounts.vault_token_account.amount;
    vault.swap_active = ctx.accounts.vault_token_account_b.amount > 0;

    msg!("Position closed: liquidity={}, rent returned to admin={}", liquidity, extra);
    Ok(())
}

pub fn increase_liquidity<'a, 'b, 'c: 'info, 'info>(
    ctx: Context<'a, 'b, 'c, 'info, VaultPosition<'info>>,
    liquidity: u128,
    amount_0_max: u64,
    amount_1_max: u64,
) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.vault_state.paused, VaultError::VaultPaused);
    require!(liquidity > 0, VaultError::ZeroAmount);
    require!(
        amount_0_max <= a.vault_token_account.amount
            && amount_1_max <= a.vault_token_account_b.amount,
        VaultError::InsufficientLiquidity
    );

    let mint = a.vault_state.token_mint;
    let bump = [a.vault_state.bump];
    let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &bump];
    let signer = &[seeds];

    let accounts = cpi::accounts::IncreaseLiquidityV2 {
        nft_owner: a.vault_state.to_account_info(),
        nft_account: a.position_nft_account.to_account_info(),
        pool_state: a.pool_state.to_account_info(),
        protocol_position: a.personal_position.to_account_info(),
        personal_position: a.personal_position.to_account_info(),
        tick_array_lower: a.tick_array_lower.to_account_info(),
        tick_array_upper: a.tick_array_upper.to_account_info(),
        token_account_0: a.vault_token_account.to_account_info(),
        token_account_1: a.vault_token_account_b.to_account_info(),
        token_vault_0: a.token_vault_0.to_account_info(),
        token_vault_1: a.token_vault_1.to_account_info(),
        token_program: a.token_program.to_account_info(),
        token_program_2022: a.token_program_2022.to_account_info(),
        vault_0_mint: a.vault_0_mint.to_account_info(),
        vault_1_mint: a.vault_1_mint.to_account_info(),
    };

    cpi::increase_liquidity_v2(
        CpiContext::new_with_signer(a.clmm_program.to_account_info(), accounts, signer)
            .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        liquidity,
        amount_0_max,
        amount_1_max,
        None,
    )?;

    a.vault_state.swap_active = true;
    msg!("Position liquidity added: {}", liquidity);
    Ok(())
}

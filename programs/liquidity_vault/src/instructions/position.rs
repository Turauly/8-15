//! Неделя 13. Vault как провайдер ликвидности в CLMM-пуле Raydium:
//! открыть позицию → собрать комиссии → закрыть позицию. Только admin.
//! NFT позиции принадлежит PDA authority, поэтому распоряжаться позицией может только программа.
use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    associated_token::AssociatedToken,
    memo::Memo,
    metadata::Metadata,
    token::{Mint, Token, TokenAccount},
    token_2022::Token2022,
};
use raydium_clmm_cpi::{cpi, states::PersonalPositionState};

use crate::{errors::VaultError, instructions::set_pool::pool_mints, state::*};

fn authority_seeds<'a>(vault_key: &'a Pubkey, bump: &'a [u8; 1]) -> [&'a [u8]; 3] {
    [AUTHORITY_SEED, vault_key.as_ref(), bump]
}

/// Наши хранилища и их mint-ы в порядке token_0 / token_1 пула.
fn order_by_pool<'info>(
    pool: &AccountInfo<'info>,
    deposit_mint: &Account<'info, Mint>,
    deposit_vault: &Account<'info, TokenAccount>,
    second_mint: &Account<'info, Mint>,
    second_vault: &Account<'info, TokenAccount>,
) -> Result<(AccountInfo<'info>, AccountInfo<'info>, AccountInfo<'info>, AccountInfo<'info>, bool)> {
    let (m0, _) = pool_mints(pool)?;
    if m0 == deposit_mint.key() {
        Ok((
            deposit_vault.to_account_info(),
            second_vault.to_account_info(),
            deposit_mint.to_account_info(),
            second_mint.to_account_info(),
            true,
        ))
    } else {
        Ok((
            second_vault.to_account_info(),
            deposit_vault.to_account_info(),
            second_mint.to_account_info(),
            deposit_mint.to_account_info(),
            false,
        ))
    }
}

// ───────────────────────────── open ─────────────────────────────

#[derive(Accounts)]
pub struct OpenClmmPosition<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        has_one = admin,
        has_one = pool @ VaultError::PoolNotSet,
        has_one = deposit_vault,
        has_one = second_vault,
        has_one = deposit_mint,
        has_one = second_mint,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// PDA authority: платит rent за аккаунты позиции и владеет NFT.
    #[account(mut, seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump = vault_state.authority_bump)]
    pub authority: SystemAccount<'info>,

    /// Новый keypair для mint NFT позиции (подписывает клиент).
    #[account(mut)]
    pub position_nft_mint: Signer<'info>,
    /// CHECK: ATA(authority, position_nft_mint) — создаёт Raydium.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,
    /// CHECK: metaplex metadata PDA (with_metadata = false, но аккаунт обязателен).
    #[account(mut)]
    pub metadata_account: UncheckedAccount<'info>,

    /// CHECK: = vault_state.pool.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: устаревший аккаунт, Raydium его не использует.
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: tick array нижней границы — проверяет Raydium (seeds).
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,
    /// CHECK: tick array верхней границы — проверяет Raydium (seeds).
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,
    /// CHECK: PDA ["position", nft_mint] — создаёт Raydium.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,

    #[account(mut)]
    pub deposit_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub second_vault: Box<Account<'info, TokenAccount>>,
    pub deposit_mint: Box<Account<'info, Mint>>,
    pub second_mint: Box<Account<'info, Mint>>,

    /// CHECK: хранилище пула token_0 — проверяет Raydium.
    #[account(mut)]
    pub pool_vault_0: UncheckedAccount<'info>,
    /// CHECK: хранилище пула token_1 — проверяет Raydium.
    #[account(mut)]
    pub pool_vault_1: UncheckedAccount<'info>,

    /// CHECK: программа Raydium CLMM.
    #[account(address = raydium_clmm_cpi::ID)]
    pub clmm_program: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub metadata_program: Program<'info, Metadata>,
    pub token_program_2022: Program<'info, Token2022>,
    // remaining_accounts: [tick_array_bitmap_extension] — если диапазон выходит за стандартный bitmap
}

#[allow(clippy::too_many_arguments)]
pub fn open_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, OpenClmmPosition<'info>>,
    tick_lower_index: i32,
    tick_upper_index: i32,
    tick_array_lower_start_index: i32,
    tick_array_upper_start_index: i32,
    liquidity: u128,
    amount_0_max: u64,
    amount_1_max: u64,
    fund_lamports: u64,
) -> Result<()> {
    let a = &ctx.accounts;
    require!(!a.vault_state.has_position(), VaultError::PositionAlreadyOpen);
    require!(tick_lower_index < tick_upper_index, VaultError::InvalidTickRange);

    // Admin пополняет PDA authority SOL-ами на rent аккаунтов позиции.
    if fund_lamports > 0 {
        system_program::transfer(
            CpiContext::new(
                a.system_program.to_account_info(),
                system_program::Transfer { from: a.admin.to_account_info(), to: a.authority.to_account_info() },
            ),
            fund_lamports,
        )?;
    }

    let (acc0, acc1, mint0, mint1, _) =
        order_by_pool(&a.pool, &a.deposit_mint, &a.deposit_vault, &a.second_mint, &a.second_vault)?;
    let before = (a.deposit_vault.amount, a.second_vault.amount);

    let vault_key = a.vault_state.key();
    let bump = [a.vault_state.authority_bump];
    let seeds = authority_seeds(&vault_key, &bump);
    let signer: &[&[&[u8]]] = &[&seeds];

    let cpi_accounts = cpi::accounts::OpenPositionV2 {
        payer: a.authority.to_account_info(),
        position_nft_owner: a.authority.to_account_info(),
        position_nft_mint: a.position_nft_mint.to_account_info(),
        position_nft_account: a.position_nft_account.to_account_info(),
        metadata_account: a.metadata_account.to_account_info(),
        pool_state: a.pool.to_account_info(),
        protocol_position: a.protocol_position.to_account_info(),
        tick_array_lower: a.tick_array_lower.to_account_info(),
        tick_array_upper: a.tick_array_upper.to_account_info(),
        personal_position: a.personal_position.to_account_info(),
        token_account_0: acc0,
        token_account_1: acc1,
        token_vault_0: a.pool_vault_0.to_account_info(),
        token_vault_1: a.pool_vault_1.to_account_info(),
        rent: a.rent.to_account_info(),
        system_program: a.system_program.to_account_info(),
        token_program: a.token_program.to_account_info(),
        associated_token_program: a.associated_token_program.to_account_info(),
        metadata_program: a.metadata_program.to_account_info(),
        token_program_2022: a.token_program_2022.to_account_info(),
        vault_0_mint: mint0,
        vault_1_mint: mint1,
    };
    let cpi_ctx = CpiContext::new_with_signer(a.clmm_program.to_account_info(), cpi_accounts, signer)
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
    // liquidity = 0 + base_flag = Some(true): Raydium сам посчитает ликвидность от amount_0_max.
    let base_flag = if liquidity == 0 { Some(true) } else { None };
    cpi::open_position_v2(
        cpi_ctx,
        tick_lower_index,
        tick_upper_index,
        tick_array_lower_start_index,
        tick_array_upper_start_index,
        liquidity,
        amount_0_max,
        amount_1_max,
        false,
        base_flag,
    )?;

    let accs = ctx.accounts;
    accs.deposit_vault.reload()?;
    accs.second_vault.reload()?;
    let v = &mut accs.vault_state;
    v.position_nft_mint = accs.position_nft_mint.key();

    emit!(PositionEvent {
        kind: 0,
        nft_mint: v.position_nft_mint,
        deposit_delta: accs.deposit_vault.amount as i64 - before.0 as i64,
        second_delta: accs.second_vault.amount as i64 - before.1 as i64,
    });
    msg!("Позиция открыта, тики [{}, {}]", tick_lower_index, tick_upper_index);
    Ok(())
}

// ─────────────────────── collect fees / close ───────────────────────

#[derive(Accounts)]
pub struct ManageClmmPosition<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        has_one = admin,
        has_one = pool @ VaultError::PoolNotSet,
        has_one = deposit_vault,
        has_one = second_vault,
        has_one = deposit_mint,
        has_one = second_mint,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(mut, seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump = vault_state.authority_bump)]
    pub authority: SystemAccount<'info>,

    /// CHECK: = vault_state.position_nft_mint.
    #[account(mut, address = vault_state.position_nft_mint @ VaultError::NoPosition)]
    pub position_nft_mint: UncheckedAccount<'info>,
    /// CHECK: ATA(authority, nft_mint) — проверяет Raydium.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,
    /// CHECK: PDA ["position", nft_mint] — читаем и проверяем в handler.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,

    /// CHECK: = vault_state.pool.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: устаревший аккаунт.
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: проверяет Raydium.
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,
    /// CHECK: проверяет Raydium.
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,

    #[account(mut)]
    pub deposit_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub second_vault: Box<Account<'info, TokenAccount>>,
    pub deposit_mint: Box<Account<'info, Mint>>,
    pub second_mint: Box<Account<'info, Mint>>,

    /// CHECK: проверяет Raydium.
    #[account(mut)]
    pub pool_vault_0: UncheckedAccount<'info>,
    /// CHECK: проверяет Raydium.
    #[account(mut)]
    pub pool_vault_1: UncheckedAccount<'info>,

    /// CHECK: программа Raydium CLMM.
    #[account(address = raydium_clmm_cpi::ID)]
    pub clmm_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    pub memo_program: Program<'info, Memo>,
    // remaining_accounts: [tick_array_bitmap_extension?]
}

fn read_position(ai: &AccountInfo, expected_mint: &Pubkey) -> Result<(u128, i32, i32)> {
    require_keys_eq!(*ai.owner, raydium_clmm_cpi::ID, VaultError::NoPosition);
    let data = ai.try_borrow_data()?;
    let p = PersonalPositionState::try_deserialize(&mut &data[..])?;
    require_keys_eq!(p.nft_mint, *expected_mint, VaultError::NoPosition);
    Ok((p.liquidity, p.tick_lower_index, p.tick_upper_index))
}

/// decrease_liquidity_v2: при liquidity = 0 только забирает накопленные комиссии.
fn decrease<'info>(
    ctx: &Context<'_, '_, 'info, 'info, ManageClmmPosition<'info>>,
    liquidity: u128,
    amount_0_min: u64,
    amount_1_min: u64,
) -> Result<()> {
    let a = &ctx.accounts;
    let (acc0, acc1, mint0, mint1, _) =
        order_by_pool(&a.pool, &a.deposit_mint, &a.deposit_vault, &a.second_mint, &a.second_vault)?;
    let vault_key = a.vault_state.key();
    let bump = [a.vault_state.authority_bump];
    let seeds = authority_seeds(&vault_key, &bump);
    let signer: &[&[&[u8]]] = &[&seeds];

    let cpi_accounts = cpi::accounts::DecreaseLiquidityV2 {
        nft_owner: a.authority.to_account_info(),
        nft_account: a.position_nft_account.to_account_info(),
        personal_position: a.personal_position.to_account_info(),
        pool_state: a.pool.to_account_info(),
        protocol_position: a.protocol_position.to_account_info(),
        token_vault_0: a.pool_vault_0.to_account_info(),
        token_vault_1: a.pool_vault_1.to_account_info(),
        tick_array_lower: a.tick_array_lower.to_account_info(),
        tick_array_upper: a.tick_array_upper.to_account_info(),
        recipient_token_account_0: acc0,
        recipient_token_account_1: acc1,
        token_program: a.token_program.to_account_info(),
        token_program_2022: a.token_program_2022.to_account_info(),
        memo_program: a.memo_program.to_account_info(),
        vault_0_mint: mint0,
        vault_1_mint: mint1,
    };
    let cpi_ctx = CpiContext::new_with_signer(a.clmm_program.to_account_info(), cpi_accounts, signer)
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
    cpi::decrease_liquidity_v2(cpi_ctx, liquidity, amount_0_min, amount_1_min)
}

pub fn collect_fees_handler<'info>(ctx: Context<'_, '_, 'info, 'info, ManageClmmPosition<'info>>) -> Result<()> {
    require!(ctx.accounts.vault_state.has_position(), VaultError::NoPosition);
    read_position(&ctx.accounts.personal_position, &ctx.accounts.vault_state.position_nft_mint)?;
    let before = (ctx.accounts.deposit_vault.amount, ctx.accounts.second_vault.amount);

    decrease(&ctx, 0, 0, 0)?;

    let a = ctx.accounts;
    a.deposit_vault.reload()?;
    a.second_vault.reload()?;
    let fees_deposit = a.deposit_vault.amount - before.0;
    let fees_second = a.second_vault.amount - before.1;
    emit!(FeesCollectedEvent { fees_deposit_token: fees_deposit, fees_second_token: fees_second });
    msg!("Комиссии: {} депозитного, {} второго токена", fees_deposit, fees_second);
    Ok(())
}

pub fn close_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, ManageClmmPosition<'info>>,
    amount_0_min: u64,
    amount_1_min: u64,
) -> Result<()> {
    require!(ctx.accounts.vault_state.has_position(), VaultError::NoPosition);
    let (liquidity, _, _) =
        read_position(&ctx.accounts.personal_position, &ctx.accounts.vault_state.position_nft_mint)?;
    let before = (ctx.accounts.deposit_vault.amount, ctx.accounts.second_vault.amount);

    // 1. Вывести всю ликвидность (+ комиссии) обратно в хранилища vault.
    if liquidity > 0 {
        decrease(&ctx, liquidity, amount_0_min, amount_1_min)?;
    } else {
        decrease(&ctx, 0, 0, 0)?;
    }

    // 2. Сжечь NFT и закрыть аккаунты позиции (rent вернётся PDA authority).
    {
        let a = &ctx.accounts;
        let vault_key = a.vault_state.key();
        let bump = [a.vault_state.authority_bump];
        let seeds = authority_seeds(&vault_key, &bump);
        let signer: &[&[&[u8]]] = &[&seeds];
        let cpi_accounts = cpi::accounts::ClosePosition {
            nft_owner: a.authority.to_account_info(),
            position_nft_mint: a.position_nft_mint.to_account_info(),
            position_nft_account: a.position_nft_account.to_account_info(),
            personal_position: a.personal_position.to_account_info(),
            system_program: a.system_program.to_account_info(),
            token_program: a.token_program.to_account_info(),
        };
        cpi::close_position(CpiContext::new_with_signer(a.clmm_program.to_account_info(), cpi_accounts, signer))?;
    }

    let a = ctx.accounts;
    a.deposit_vault.reload()?;
    a.second_vault.reload()?;
    let v = &mut a.vault_state;
    let nft = v.position_nft_mint;
    v.position_nft_mint = Pubkey::default();
    emit!(PositionEvent {
        kind: 1,
        nft_mint: nft,
        deposit_delta: a.deposit_vault.amount as i64 - before.0 as i64,
        second_delta: a.second_vault.amount as i64 - before.1 as i64,
    });
    msg!("Позиция закрыта");
    Ok(())
}

#[event]
pub struct PositionEvent {
    /// 0 = открыта, 1 = закрыта
    pub kind: u8,
    pub nft_mint: Pubkey,
    /// Изменение балансов хранилищ vault (открытие — отрицательное).
    pub deposit_delta: i64,
    pub second_delta: i64,
}

#[event]
pub struct FeesCollectedEvent {
    pub fees_deposit_token: u64,
    pub fees_second_token: u64,
}

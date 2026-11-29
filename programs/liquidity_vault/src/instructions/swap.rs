//! Неделя 12. Vault обменивает токены через CLMM-пул Raydium (CPI swap_v2).
//! Подписывает программа от имени PDA authority; запускать может только admin.
use anchor_lang::prelude::*;
use anchor_spl::{
    memo::Memo,
    token::{Mint, Token, TokenAccount},
    token_2022::Token2022,
};
use raydium_clmm_cpi::cpi;

use crate::{errors::VaultError, state::*};

#[derive(Accounts)]
pub struct VaultSwap<'info> {
    pub admin: Signer<'info>,

    #[account(
        has_one = admin,
        has_one = pool @ VaultError::PoolNotSet,
        has_one = deposit_vault,
        has_one = second_vault,
        has_one = deposit_mint,
        has_one = second_mint,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// CHECK: PDA-подписант vault.
    #[account(seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump = vault_state.authority_bump)]
    pub authority: UncheckedAccount<'info>,

    #[account(mut)]
    pub deposit_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub second_vault: Box<Account<'info, TokenAccount>>,
    pub deposit_mint: Box<Account<'info, Mint>>,
    pub second_mint: Box<Account<'info, Mint>>,

    /// CHECK: программа Raydium CLMM.
    #[account(address = raydium_clmm_cpi::ID)]
    pub clmm_program: UncheckedAccount<'info>,
    /// CHECK: проверяет Raydium (address = pool.amm_config).
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: равен vault_state.pool (has_one), остальное проверяет Raydium.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: хранилище пула для входящего токена — проверяет Raydium.
    #[account(mut)]
    pub input_pool_vault: UncheckedAccount<'info>,
    /// CHECK: хранилище пула для исходящего токена — проверяет Raydium.
    #[account(mut)]
    pub output_pool_vault: UncheckedAccount<'info>,
    /// CHECK: observation-аккаунт пула — проверяет Raydium.
    #[account(mut)]
    pub observation_state: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    pub memo_program: Program<'info, Memo>,
    // remaining_accounts: [tick_array_bitmap_extension?, tick_array, tick_array, ...]
}

/// `sell_deposit = true`: депозитный токен → второй; `false`: второй → депозитный.
pub fn handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, VaultSwap<'info>>,
    amount_in: u64,
    min_amount_out: u64,
    sell_deposit: bool,
) -> Result<()> {
    require!(amount_in > 0, VaultError::ZeroAmount);
    let a = &ctx.accounts;

    let (input, output, input_mint, output_mint) = if sell_deposit {
        (&a.deposit_vault, &a.second_vault, &a.deposit_mint, &a.second_mint)
    } else {
        (&a.second_vault, &a.deposit_vault, &a.second_mint, &a.deposit_mint)
    };
    let out_before = output.amount;

    let vault_key = a.vault_state.key();
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[a.vault_state.authority_bump]];
    let signer = &[seeds];

    let cpi_accounts = cpi::accounts::SwapSingleV2 {
        payer: a.authority.to_account_info(),
        amm_config: a.amm_config.to_account_info(),
        pool_state: a.pool.to_account_info(),
        input_token_account: input.to_account_info(),
        output_token_account: output.to_account_info(),
        input_vault: a.input_pool_vault.to_account_info(),
        output_vault: a.output_pool_vault.to_account_info(),
        observation_state: a.observation_state.to_account_info(),
        token_program: a.token_program.to_account_info(),
        token_program_2022: a.token_program_2022.to_account_info(),
        memo_program: a.memo_program.to_account_info(),
        input_vault_mint: input_mint.to_account_info(),
        output_vault_mint: output_mint.to_account_info(),
    };
    let cpi_ctx = CpiContext::new_with_signer(a.clmm_program.to_account_info(), cpi_accounts, signer)
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
    // is_base_input = true: точно отдаём amount_in, получаем не меньше min_amount_out.
    // sqrt_price_limit = 0 → без ограничения цены (защита — через min_amount_out).
    cpi::swap_v2(cpi_ctx, amount_in, min_amount_out, 0, true)?;

    // Двойная проверка slippage на нашей стороне.
    let output_ai = if sell_deposit { &mut ctx.accounts.second_vault } else { &mut ctx.accounts.deposit_vault };
    output_ai.reload()?;
    let received = output_ai.amount.checked_sub(out_before).ok_or(VaultError::MathOverflow)?;
    require!(received >= min_amount_out, VaultError::SlippageExceeded);

    emit!(SwapEvent { sell_deposit, amount_in, amount_out: received });
    msg!("Swap: отдали {}, получили {}", amount_in, received);
    Ok(())
}

#[event]
pub struct SwapEvent {
    pub sell_deposit: bool,
    pub amount_in: u64,
    pub amount_out: u64,
}

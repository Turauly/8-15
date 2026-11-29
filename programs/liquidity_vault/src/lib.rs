//! Liquidity Vault — учебный DeFi-vault на Solana (недели 8–14).
//!
//! Пользователи вносят токены и получают share-токены (долю в «котле»).
//! Администратор обменивает токены и размещает их в CLMM-пуле Raydium,
//! но забрать токены себе не может: ими владеет PDA программы.
use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod math;
pub mod state;

use instructions::*;

declare_id!("BtVPg6QESSwC4MBzWLYmwQsqK9ux4isyypX2RboUDuer");

#[program]
pub mod liquidity_vault {
    use super::*;

    // ── Неделя 8: каркас ──
    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        instructions::initialize_vault::handler(ctx)
    }

    pub fn open_user_account(ctx: Context<OpenUserAccount>) -> Result<()> {
        instructions::open_user_account::handler(ctx)
    }

    // ── Неделя 9: депозит ──
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        instructions::deposit::handler(ctx, amount)
    }

    // ── Неделя 10: вывод ──
    pub fn withdraw(ctx: Context<Withdraw>, shares: u64) -> Result<()> {
        instructions::withdraw::handler(ctx, shares)
    }

    // ── Неделя 12: пул и swap через Raydium ──
    pub fn set_pool(ctx: Context<SetPool>) -> Result<()> {
        instructions::set_pool::handler(ctx)
    }

    pub fn swap<'info>(
        ctx: Context<'_, '_, 'info, 'info, VaultSwap<'info>>,
        amount_in: u64,
        min_amount_out: u64,
        sell_deposit: bool,
    ) -> Result<()> {
        instructions::swap::handler(ctx, amount_in, min_amount_out, sell_deposit)
    }

    // ── Неделя 13: позиция в CLMM ──
    #[allow(clippy::too_many_arguments)]
    pub fn open_clmm_position<'info>(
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
        instructions::position::open_handler(
            ctx,
            tick_lower_index,
            tick_upper_index,
            tick_array_lower_start_index,
            tick_array_upper_start_index,
            liquidity,
            amount_0_max,
            amount_1_max,
            fund_lamports,
        )
    }

    pub fn collect_fees<'info>(ctx: Context<'_, '_, 'info, 'info, ManageClmmPosition<'info>>) -> Result<()> {
        instructions::position::collect_fees_handler(ctx)
    }

    pub fn close_clmm_position<'info>(
        ctx: Context<'_, '_, 'info, 'info, ManageClmmPosition<'info>>,
        amount_0_min: u64,
        amount_1_min: u64,
    ) -> Result<()> {
        instructions::position::close_handler(ctx, amount_0_min, amount_1_min)
    }
}

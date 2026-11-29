//! Неделя 12. Подключить к vault CLMM-пул Raydium и создать второе хранилище.
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use raydium_clmm_cpi::states::PoolState;

use crate::{errors::VaultError, state::*};

#[derive(Accounts)]
pub struct SetPool<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(mut, has_one = admin, has_one = deposit_mint)]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// CHECK: PDA-подписант vault.
    #[account(seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump = vault_state.authority_bump)]
    pub authority: UncheckedAccount<'info>,

    /// CHECK: проверяется в handler: владелец — программа Raydium CLMM, тип — PoolState.
    #[account(owner = raydium_clmm_cpi::ID @ VaultError::InvalidPoolAccount)]
    pub pool: UncheckedAccount<'info>,

    pub deposit_mint: Box<Account<'info, Mint>>,
    pub second_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = admin,
        seeds = [SECOND_VAULT_SEED, vault_state.key().as_ref()],
        bump,
        token::mint = second_mint,
        token::authority = authority,
    )]
    pub second_vault: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

pub fn handler(ctx: Context<SetPool>) -> Result<()> {
    require!(!ctx.accounts.vault_state.has_pool(), VaultError::PoolAlreadySet);

    let (m0, m1) = pool_mints(&ctx.accounts.pool)?;
    let d = ctx.accounts.deposit_mint.key();
    let s = ctx.accounts.second_mint.key();
    require!(
        (m0 == d && m1 == s) || (m0 == s && m1 == d),
        VaultError::PoolMintMismatch
    );

    let v = &mut ctx.accounts.vault_state;
    v.pool = ctx.accounts.pool.key();
    v.second_mint = s;
    v.second_vault = ctx.accounts.second_vault.key();
    msg!("Пул подключён: {}", v.pool);
    Ok(())
}

/// Прочитать token_mint_0 / token_mint_1 из PoolState Raydium.
/// Раскладка: [8 discriminator][1 bump][32 amm_config][32 owner][32 mint_0][32 mint_1]...
pub fn pool_mints(pool: &AccountInfo) -> Result<(Pubkey, Pubkey)> {
    require_keys_eq!(*pool.owner, raydium_clmm_cpi::ID, VaultError::InvalidPoolAccount);
    let data = pool.try_borrow_data()?;
    require!(data.len() >= 137, VaultError::InvalidPoolAccount);
    require!(&data[..8] == PoolState::DISCRIMINATOR, VaultError::InvalidPoolAccount);
    let m0 = Pubkey::try_from(&data[73..105]).map_err(|_| error!(VaultError::InvalidPoolAccount))?;
    let m1 = Pubkey::try_from(&data[105..137]).map_err(|_| error!(VaultError::InvalidPoolAccount))?;
    Ok((m0, m1))
}

//! Неделя 8. «Создать vault»: настройки, share-токен и хранилище — один раз.
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::state::*;

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    pub deposit_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = admin,
        space = 8 + VaultState::INIT_SPACE,
        seeds = [VAULT_SEED, deposit_mint.key().as_ref()],
        bump,
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// CHECK: PDA без данных и без приватного ключа. Владеет хранилищами,
    /// выпускает share-токены и владеет NFT позиции. Подписывает только программа.
    #[account(seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,

    #[account(
        init,
        payer = admin,
        seeds = [SHARE_MINT_SEED, vault_state.key().as_ref()],
        bump,
        mint::decimals = deposit_mint.decimals,
        mint::authority = authority,
    )]
    pub share_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = admin,
        seeds = [DEPOSIT_VAULT_SEED, vault_state.key().as_ref()],
        bump,
        token::mint = deposit_mint,
        token::authority = authority,
    )]
    pub deposit_vault: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

pub fn handler(ctx: Context<InitializeVault>) -> Result<()> {
    let v = &mut ctx.accounts.vault_state;
    v.admin = ctx.accounts.admin.key();
    v.deposit_mint = ctx.accounts.deposit_mint.key();
    v.share_mint = ctx.accounts.share_mint.key();
    v.deposit_vault = ctx.accounts.deposit_vault.key();
    v.total_deposited = 0;
    v.pool = Pubkey::default();
    v.second_mint = Pubkey::default();
    v.second_vault = Pubkey::default();
    v.position_nft_mint = Pubkey::default();
    v.bump = ctx.bumps.vault_state;
    v.authority_bump = ctx.bumps.authority;
    msg!("Vault создан: {}", v.key());
    Ok(())
}

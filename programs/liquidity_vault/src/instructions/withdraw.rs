//! Неделя 10. «Вывести»: сжечь share (подпись пользователя) → перевести токены
//! из хранилища (подпись программы от имени PDA). Оба шага — CPI в Token Program.
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, Token, TokenAccount, Transfer};

use crate::{errors::VaultError, instructions::deposit::require_vault_idle, math, state::*};

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub user: Signer<'info>,

    #[account(mut, has_one = deposit_vault, has_one = share_mint)]
    pub vault_state: Box<Account<'info, VaultState>>,

    /// CHECK: PDA-подписант vault.
    #[account(seeds = [AUTHORITY_SEED, vault_state.key().as_ref()], bump = vault_state.authority_bump)]
    pub authority: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [USER_SEED, vault_state.key().as_ref(), user.key().as_ref()],
        bump = user_account.bump,
    )]
    pub user_account: Box<Account<'info, UserAccount>>,

    #[account(mut)]
    pub deposit_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub share_mint: Box<Account<'info, Mint>>,

    #[account(mut, token::mint = vault_state.deposit_mint, token::authority = user)]
    pub user_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint, token::authority = user)]
    pub user_share_account: Box<Account<'info, TokenAccount>>,

    #[account(address = vault_state.second_vault)]
    pub second_vault: Option<Box<Account<'info, TokenAccount>>>,

    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<Withdraw>, shares: u64) -> Result<()> {
    require!(shares > 0, VaultError::ZeroAmount);
    require_vault_idle(&ctx.accounts.vault_state, &ctx.accounts.second_vault)?;

    // 1. Сколько токенов положено.
    let total_assets = ctx.accounts.deposit_vault.amount;
    let total_shares = ctx.accounts.share_mint.supply;
    let amount = math::assets_for_shares(shares, total_assets, total_shares)?;
    require!(amount > 0, VaultError::ZeroOut);

    // 2. Сжечь share пользователя. Подписывает пользователь.
    token::burn(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Burn {
                mint: ctx.accounts.share_mint.to_account_info(),
                from: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        shares,
    )?;

    // 3. Хранилище → пользователь. Подписывает программа от имени PDA.
    let vault_key = ctx.accounts.vault_state.key();
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[ctx.accounts.vault_state.authority_bump]];
    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.deposit_vault.to_account_info(),
                to: ctx.accounts.user_token_account.to_account_info(),
                authority: ctx.accounts.authority.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )?;

    let v = &mut ctx.accounts.vault_state;
    v.total_deposited = v.total_deposited.saturating_sub(amount);
    let ua = &mut ctx.accounts.user_account;
    ua.withdrawn = ua.withdrawn.checked_add(amount).ok_or(VaultError::MathOverflow)?;

    emit!(WithdrawEvent { user: ua.owner, shares, amount });
    msg!("Сожжено {} share, выведено {} токенов", shares, amount);
    Ok(())
}

#[event]
pub struct WithdrawEvent {
    pub user: Pubkey,
    pub shares: u64,
    pub amount: u64,
}

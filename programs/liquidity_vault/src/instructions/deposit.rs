//! Неделя 9. «Внести токены»: посчитать share → перевести токены в vault (подпись
//! пользователя) → выпустить share (подпись программы от имени PDA authority).
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount, Transfer};

use crate::{errors::VaultError, math, state::*};

#[derive(Accounts)]
pub struct Deposit<'info> {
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

    /// Нужен, только если к vault уже подключён пул (неделя 12+).
    #[account(address = vault_state.second_vault)]
    pub second_vault: Option<Box<Account<'info, TokenAccount>>>,

    pub token_program: Program<'info, Token>,
}

/// Пока средства в позиции или во втором токене, честно посчитать долю нельзя
/// (упрощение учебной версии, см. неделю 13).
pub fn require_vault_idle(v: &VaultState, second: &Option<Box<Account<TokenAccount>>>) -> Result<()> {
    require!(!v.has_position(), VaultError::PositionOpen);
    if v.has_pool() {
        let sv = second.as_ref().ok_or(VaultError::SecondTokenNotEmpty)?;
        require!(sv.amount == 0, VaultError::SecondTokenNotEmpty);
    }
    Ok(())
}

pub fn handler(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::ZeroAmount);
    require_vault_idle(&ctx.accounts.vault_state, &ctx.accounts.second_vault)?;

    // 1. Сколько share положено.
    let total_assets = ctx.accounts.deposit_vault.amount;
    let total_shares = ctx.accounts.share_mint.supply;
    let shares = math::shares_for_deposit(amount, total_assets, total_shares)?;
    require!(shares > 0, VaultError::ZeroShares);

    // 2. Токены пользователя → хранилище. Подписывает пользователь.
    token::transfer(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user_token_account.to_account_info(),
                to: ctx.accounts.deposit_vault.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        amount,
    )?;

    // 3. Выпуск share. Подписывает программа seeds-ами PDA authority.
    let vault_key = ctx.accounts.vault_state.key();
    let seeds: &[&[u8]] = &[AUTHORITY_SEED, vault_key.as_ref(), &[ctx.accounts.vault_state.authority_bump]];
    token::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.share_mint.to_account_info(),
                to: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.authority.to_account_info(),
            },
            &[seeds],
        ),
        shares,
    )?;

    // 4. Учёт.
    let v = &mut ctx.accounts.vault_state;
    v.total_deposited = v.total_deposited.checked_add(amount).ok_or(VaultError::MathOverflow)?;
    let ua = &mut ctx.accounts.user_account;
    ua.deposited = ua.deposited.checked_add(amount).ok_or(VaultError::MathOverflow)?;

    emit!(DepositEvent { user: ua.owner, amount, shares });
    msg!("Внесено {} токенов, выпущено {} share", amount, shares);
    Ok(())
}

#[event]
pub struct DepositEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub shares: u64,
}

//! Неделя 8. «Открыть позицию» пользователя = создать его карточку.
//! Адрес вычисляется из адреса пользователя: ["user", vault_state, user].
use anchor_lang::prelude::*;

use crate::state::*;

#[derive(Accounts)]
pub struct OpenUserAccount<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        init,
        payer = user,
        space = 8 + UserAccount::INIT_SPACE,
        seeds = [USER_SEED, vault_state.key().as_ref(), user.key().as_ref()],
        bump,
    )]
    pub user_account: Box<Account<'info, UserAccount>>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<OpenUserAccount>) -> Result<()> {
    let ua = &mut ctx.accounts.user_account;
    ua.owner = ctx.accounts.user.key();
    ua.vault = ctx.accounts.vault_state.key();
    ua.deposited = 0;
    ua.withdrawn = 0;
    ua.bump = ctx.bumps.user_account;
    Ok(())
}

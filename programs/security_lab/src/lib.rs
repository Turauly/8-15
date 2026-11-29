//! Security & Exploit Lab (силлабус, неделя 12).
//!
//! «Копилка» на SOL: у каждого пользователя свой PDA-банк, с каждого депозита берётся
//! комиссия 1% в общий конфиг, комиссии может забрать только админ.
//!
//! В программе НАМЕРЕННО оставлены две уязвимые инструкции (суффикс `_insecure`) и рядом —
//! их исправленные версии. Эксплойты и проверка исправлений — в `tests/security_lab.ts`,
//! разбор — в `security-lab/README.md`.
//!
//! НЕ ИСПОЛЬЗУЙТЕ `_insecure`-инструкции как образец: они существуют только для лабораторной.
use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("AZH2JqrDw1KKoEBZ1f9hYvZqAfkcRyQBp1TYCQMJYX6d");

pub const FEE_BPS: u64 = 100; // 1%

#[program]
pub mod security_lab {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>) -> Result<()> {
        ctx.accounts.config.admin = ctx.accounts.admin.key();
        ctx.accounts.config.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn open_bank(ctx: Context<OpenBank>) -> Result<()> {
        ctx.accounts.bank.owner = ctx.accounts.owner.key();
        ctx.accounts.bank.bump = ctx.bumps.bank;
        Ok(())
    }

    /// Положить SOL в свой банк; 1% уходит в конфиг как комиссия.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, LabError::ZeroAmount);
        let fee = amount * FEE_BPS / 10_000;
        let sys = ctx.accounts.system_program.to_account_info();
        system_program::transfer(
            CpiContext::new(
                sys.clone(),
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.bank.to_account_info(),
                },
            ),
            amount - fee,
        )?;
        system_program::transfer(
            CpiContext::new(
                sys,
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.config.to_account_info(),
                },
            ),
            fee,
        )?;
        Ok(())
    }

    // ───────────── УЯЗВИМОСТЬ 1: нет проверки подписи ─────────────

    /// ❌ УЯЗВИМО. Проверяет, что `authority` — владелец банка, но НЕ проверяет, что он подписал
    /// транзакцию. Любой может передать чужой адрес как `authority` и вывести чужие SOL себе.
    pub fn withdraw_insecure(ctx: Context<WithdrawInsecure>, amount: u64) -> Result<()> {
        require_keys_eq!(ctx.accounts.bank.owner, ctx.accounts.authority.key(), LabError::NotOwner);
        move_lamports(&ctx.accounts.bank.to_account_info(), &ctx.accounts.recipient, amount)
    }

    /// ✅ ИСПРАВЛЕНО: `authority: Signer` + банк найден по seeds от `authority` + `has_one = owner`.
    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        move_lamports(&ctx.accounts.bank.to_account_info(), &ctx.accounts.owner.to_account_info(), amount)
    }

    // ───────────── УЯЗВИМОСТЬ 2: нет проверки прав (has_one admin) ─────────────

    /// ❌ УЯЗВИМО. Требует подпись `caller`, но НЕ проверяет, что `caller` — текущий админ.
    /// Любой может назначить себя админом, а затем забрать все комиссии через `sweep_fees`.
    pub fn set_admin_insecure(ctx: Context<SetAdminInsecure>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.admin = new_admin;
        Ok(())
    }

    /// ✅ ИСПРАВЛЕНО: `has_one = admin` — менять админа может только текущий админ.
    pub fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.admin = new_admin;
        Ok(())
    }

    /// Забрать накопленные комиссии (всё сверх rent) — только админ.
    pub fn sweep_fees(ctx: Context<SweepFees>) -> Result<()> {
        let info = ctx.accounts.config.to_account_info();
        let rent = Rent::get()?.minimum_balance(info.data_len());
        let amount = info.lamports().saturating_sub(rent);
        move_lamports(&info, &ctx.accounts.admin.to_account_info(), amount)
    }
}

/// Перевод SOL с аккаунта программы (с данными) — напрямую через lamports,
/// с проверкой, что аккаунт остаётся rent-exempt.
fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    require!(amount > 0, LabError::ZeroAmount);
    let rent = Rent::get()?.minimum_balance(from.data_len());
    let available = from.lamports().saturating_sub(rent);
    require!(amount <= available, LabError::InsufficientFunds);
    **from.try_borrow_mut_lamports()? -= amount;
    **to.try_borrow_mut_lamports()? += amount;
    Ok(())
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Bank {
    pub owner: Pubkey,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenBank<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(init, payer = owner, space = 8 + Bank::INIT_SPACE, seeds = [b"bank", owner.key().as_ref()], bump)]
    pub bank: Account<'info, Bank>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"bank", owner.key().as_ref()], bump = bank.bump, has_one = owner)]
    pub bank: Account<'info, Bank>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawInsecure<'info> {
    #[account(mut)]
    pub bank: Account<'info, Bank>,
    /// CHECK: ❌ уязвимость — должен быть `Signer<'info>`.
    pub authority: UncheckedAccount<'info>,
    /// CHECK: получатель SOL — кто угодно.
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"bank", owner.key().as_ref()], bump = bank.bump, has_one = owner)]
    pub bank: Account<'info, Bank>,
}

#[derive(Accounts)]
pub struct SetAdminInsecure<'info> {
    pub caller: Signer<'info>,
    // ❌ уязвимость — нет `has_one = admin` (и нет поля admin вообще)
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct SetAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ LabError::NotAdmin)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct SweepFees<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ LabError::NotAdmin)]
    pub config: Account<'info, Config>,
}

#[error_code]
pub enum LabError {
    #[msg("Сумма должна быть больше нуля")]
    ZeroAmount,
    #[msg("Недостаточно средств")]
    InsufficientFunds,
    #[msg("Это не владелец банка")]
    NotOwner,
    #[msg("Только админ")]
    NotAdmin,
}

use anchor_lang::prelude::*;

pub const VAULT_SEED: &[u8] = b"vault";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const SHARE_MINT_SEED: &[u8] = b"share_mint";
pub const DEPOSIT_VAULT_SEED: &[u8] = b"deposit_vault";
pub const SECOND_VAULT_SEED: &[u8] = b"second_vault";
pub const USER_SEED: &[u8] = b"user";

/// Настройки vault. PDA: ["vault", deposit_mint]
#[account]
#[derive(InitSpace)]
pub struct VaultState {
    /// Администратор: управляет swap и CLMM-позицией, но НЕ может забрать токены себе.
    pub admin: Pubkey,
    /// Токен, который принимаем от пользователей.
    pub deposit_mint: Pubkey,
    /// Share-токен (квитанция). Mint authority = PDA authority.
    pub share_mint: Pubkey,
    /// Хранилище депозитного токена (token account, owner = PDA authority).
    pub deposit_vault: Pubkey,
    /// Сколько всего внесено (минус выведено) — для статистики.
    pub total_deposited: u64,

    /// Неделя 12+: CLMM-пул Raydium, с которым работает vault (default = не задан).
    pub pool: Pubkey,
    /// Второй токен пула.
    pub second_mint: Pubkey,
    /// Хранилище второго токена.
    pub second_vault: Pubkey,
    /// Неделя 13: NFT открытой позиции (default = позиции нет).
    pub position_nft_mint: Pubkey,

    pub bump: u8,
    pub authority_bump: u8,
}

impl VaultState {
    pub fn has_pool(&self) -> bool {
        self.pool != Pubkey::default()
    }
    pub fn has_position(&self) -> bool {
        self.position_nft_mint != Pubkey::default()
    }
}

/// «Карточка» пользователя. PDA: ["user", vault_state, owner]
#[account]
#[derive(InitSpace)]
pub struct UserAccount {
    pub owner: Pubkey,
    pub vault: Pubkey,
    /// Сколько токенов пользователь внёс за всё время.
    pub deposited: u64,
    /// Сколько токенов пользователь вывел за всё время.
    pub withdrawn: u64,
    pub bump: u8,
}

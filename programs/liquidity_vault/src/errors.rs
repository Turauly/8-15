use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Сумма должна быть больше нуля")]
    ZeroAmount,
    #[msg("Слишком маленькая сумма: share-токенов получится 0")]
    ZeroShares,
    #[msg("Слишком мало share-токенов: токенов к выводу получится 0")]
    ZeroOut,
    #[msg("Арифметическое переполнение")]
    MathOverflow,
    #[msg("Средства vault сейчас в CLMM-позиции: сначала закройте её")]
    PositionOpen,
    #[msg("В vault есть второй токен: сначала обменяйте его обратно в депозитный")]
    SecondTokenNotEmpty,
    #[msg("Пул уже задан")]
    PoolAlreadySet,
    #[msg("Пул ещё не задан")]
    PoolNotSet,
    #[msg("Пул не содержит депозитный токен vault")]
    PoolMintMismatch,
    #[msg("Позиция уже открыта")]
    PositionAlreadyOpen,
    #[msg("Позиция не открыта")]
    NoPosition,
    #[msg("Неверный аккаунт пула")]
    InvalidPoolAccount,
    #[msg("Получено меньше минимума (slippage)")]
    SlippageExceeded,
    #[msg("Неверный диапазон тиков")]
    InvalidTickRange,
}

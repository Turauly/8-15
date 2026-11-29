use anchor_lang::prelude::*;

use crate::errors::VaultError;

/// Неделя 9. Сколько share-токенов положено за `amount` токенов.
/// Первый вкладчик: 1:1. Дальше: amount ÷ total_assets × total_shares (округление вниз —
/// в пользу vault, чтобы нельзя было «выжать» лишнее округлением).
pub fn shares_for_deposit(amount: u64, total_assets: u64, total_shares: u64) -> Result<u64> {
    if total_shares == 0 || total_assets == 0 {
        return Ok(amount);
    }
    let s = (amount as u128)
        .checked_mul(total_shares as u128)
        .ok_or(VaultError::MathOverflow)?
        / (total_assets as u128);
    u64::try_from(s).map_err(|_| error!(VaultError::MathOverflow))
}

/// Неделя 10. Сколько токенов отдать за `shares`: shares ÷ total_shares × total_assets.
pub fn assets_for_shares(shares: u64, total_assets: u64, total_shares: u64) -> Result<u64> {
    require!(total_shares > 0, VaultError::ZeroOut);
    let a = (shares as u128)
        .checked_mul(total_assets as u128)
        .ok_or(VaultError::MathOverflow)?
        / (total_shares as u128);
    u64::try_from(a).map_err(|_| error!(VaultError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_depositor_gets_1_to_1() {
        assert_eq!(shares_for_deposit(1_000, 0, 0).unwrap(), 1_000);
    }

    #[test]
    fn example_from_methodichka() {
        // 1 100 токенов в vault, 1 000 share. Внесли 110 → 100 share.
        assert_eq!(shares_for_deposit(110, 1_100, 1_000).unwrap(), 100);
        // И обратно: 100 share → 110 токенов.
        assert_eq!(assets_for_shares(100, 1_210, 1_100).unwrap(), 110);
    }

    #[test]
    fn rounding_down_favours_vault() {
        assert_eq!(shares_for_deposit(1, 3, 2).unwrap(), 0);
        assert_eq!(assets_for_shares(1, 2, 3).unwrap(), 0);
    }
}

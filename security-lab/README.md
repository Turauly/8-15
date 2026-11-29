# Security & Exploit Lab (силлабус, неделя 12)

> Задание: получить намеренно уязвимую программу, найти уязвимость, провести exploit и исправить её.

Программа: [`programs/security_lab`](../programs/security_lab/src/lib.rs) — «копилка» на SOL.
У каждого пользователя свой PDA-банк (`["bank", owner]`), с каждого депозита 1% уходит в общий
конфиг (`["config"]`), комиссии может забрать только админ.

В программе **специально** оставлены две уязвимые инструкции (`*_insecure`) и рядом — исправленные.
Эксплойты и проверка исправлений: [`tests/security_lab.ts`](../tests/security_lab.ts), запуск — `anchor test`.

```
security-lab (силлабус, неделя 12)
  Уязвимость 1: нет проверки подписи (Missing Signer Check)
    ✔ ЭКСПЛОЙТ: Mallory выводит 2 SOL из банка Alice без её подписи
    ✔ ИСПРАВЛЕНИЕ: та же атака на `withdraw` отклоняется (ConstraintSeeds)
    ✔ ИСПРАВЛЕНИЕ: без подписи владельца транзакцию нельзя даже подписать
    ✔ а сама Alice выводит свои SOL как обычно
  Уязвимость 2: нет проверки прав админа (Missing has_one)
    ✔ ИСПРАВЛЕНИЕ: `set_admin` не даёт Mallory стать админом (NotAdmin)
    ✔ ЭКСПЛОЙТ: Mallory назначает себя админом и забирает все комиссии
```

---

## Уязвимость 1 — Missing Signer Check (кража чужих средств)

**Где:** `withdraw_insecure`

```rust
pub fn withdraw_insecure(ctx: Context<WithdrawInsecure>, amount: u64) -> Result<()> {
    require_keys_eq!(ctx.accounts.bank.owner, ctx.accounts.authority.key(), LabError::NotOwner);
    move_lamports(&ctx.accounts.bank.to_account_info(), &ctx.accounts.recipient, amount)
}

pub struct WithdrawInsecure<'info> {
    #[account(mut)] pub bank: Account<'info, Bank>,
    pub authority: UncheckedAccount<'info>,     // ❌ не Signer
    #[account(mut)] pub recipient: UncheckedAccount<'info>,
}
```

**В чём ошибка.** Программа сравнивает *адрес* `authority` с владельцем банка, но не проверяет,
что этот адрес **подписал** транзакцию. Публичный ключ знают все — значит, любой может
подставить его.

**Exploit.** Mallory отправляет транзакцию, где `authority = адрес Alice` (без её подписи),
`recipient = Mallory`. Проверка `bank.owner == authority` проходит → 2 SOL Alice уходят Mallory.
Подписывает транзакцию только Mallory.

**Исправление** (`withdraw`):

```rust
pub struct Withdraw<'info> {
    #[account(mut)] pub owner: Signer<'info>,                       // ✅ обязательная подпись
    #[account(mut, seeds = [b"bank", owner.key().as_ref()],         // ✅ банк выводится из подписанта
              bump = bank.bump, has_one = owner)]                   // ✅ и принадлежит ему
    pub bank: Account<'info, Bank>,
}
```

Три уровня защиты: `Signer` (Solana runtime проверяет подпись), `seeds` (Mallory может получить
только свой собственный банк), `has_one` (поле `owner` в данных совпадает с подписантом).
Деньги уходят только на адрес подписанта — отдельного `recipient` больше нет.

## Уязвимость 2 — Missing Authority Check (захват админки)

**Где:** `set_admin_insecure`

```rust
pub struct SetAdminInsecure<'info> {
    pub caller: Signer<'info>,                                    // подпись есть…
    #[account(mut, seeds = [b"config"], bump = config.bump)]      // ❌ …но нет has_one = admin
    pub config: Account<'info, Config>,
}
```

**В чём ошибка.** Подпись проверяется, но не проверяется, **чья** это подпись. «Подписал кто-то»
≠ «подписал админ».

**Exploit.** Mallory вызывает `set_admin_insecure(Mallory)` → становится админом → вызывает
`sweep_fees` (сама по себе безопасная, с `has_one = admin`) и забирает все накопленные комиссии.
Это эскалация привилегий: одна дыра открывает доступ к защищённой функции.

**Исправление** (`set_admin`):

```rust
pub struct SetAdmin<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ LabError::NotAdmin)]
    pub config: Account<'info, Config>,
}
```

`has_one = admin` — Anchor сравнивает `config.admin` с ключом подписанта `admin`, иначе ошибка `NotAdmin`.

---

## Чек-лист, который вынесли из лабораторной

| Проверка | Как в Anchor | Где применено в Liquidity Vault |
|---|---|---|
| Кто подписал | `Signer<'info>` | `user`, `admin` во всех инструкциях |
| Что подписант имеет право | `has_one = admin` / `constraint` | `swap`, `set_pool`, позиции — `has_one = admin` |
| Тот ли это аккаунт | `seeds` + `bump`, `address = …` | все PDA vault; `address = raydium_clmm_cpi::ID` |
| Аккаунт нашей программы и нужного типа | `Account<'info, T>` (owner + discriminator) | `VaultState`, `UserAccount` |
| Переполнения | `checked_*`, `overflow-checks = true` | `math.rs`, профиль release |
| Остаток rent-exempt при выводе SOL | проверка `minimum_balance` | `move_lamports` в этой лабе |

Другие типичные уязвимости Solana для самопроверки: подмена аккаунта без проверки owner
(`UncheckedAccount` + ручная десериализация), подмена программы в CPI (нет проверки program id),
закрытие аккаунта без обнуления данных (revival attack), неканонический bump PDA.

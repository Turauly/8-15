# Liquidity Vault — учебный DeFi-vault на Solana (недели 8–14)

**Сайт (devnet):** https://turauly.github.io/solana-week-14/ · RPC-дашборд: https://turauly.github.io/solana-week-14/dashboard.html

Пользователи вносят токен **A** в общий «котёл» и получают **share-токены** — квитанцию о своей доле.
Администратор обменивает часть средств на токен **B** через **Raydium CLMM** и размещает оба токена
в позиции с концентрированной ликвидностью, где они зарабатывают комиссии. Когда позиция закрыта
и B обменян обратно в A, пользователь сжигает share и забирает свою долю — уже с доходом.

> Работаем только в **localnet / devnet**. Ключи и seed-фразы в репозиторий не попадают (`.gitignore`).

| Неделя | Что сделано | Где в коде |
|---|---|---|
| 8 | Каркас: настройки vault, share-mint, хранилище, карточка пользователя (PDA) | `initialize_vault.rs`, `open_user_account.rs` |
| 9 | Депозит и расчёт share | `deposit.rs`, `math.rs` |
| 10 | Вывод через CPI (burn + transfer с подписью PDA) | `withdraw.rs` |
| 11 | Свои токены, CLMM-пул Raydium в devnet, ручная позиция | `scripts/w11_*.ts` |
| 12 | Второе хранилище, swap через CPI в Raydium, защита от slippage | `set_pool.rs`, `swap.rs` |
| 13 | Позиция vault в CLMM: открыть → собрать комиссии → закрыть, ребалансировка | `position.rs` |
| 14 | Веб-интерфейс (Phantom/Solflare) + страница администратора | `app/` |
| 15 | Сценарий Demo Day, ответы на вопросы жюри | [`DEMO.md`](DEMO.md) |

### Дополнительно: задания по силлабусу курса

| Неделя силлабуса | Задание | Где |
|---|---|---|
| 9 · DeFi на Solana | Интеграция DeFi-протокола в приложение | весь Liquidity Vault (Raydium CLMM) |
| 10 · RPC, API и blockchain data | Dashboard: балансы, токены, транзакции, активность программ | [`app/dashboard.html`](app/src/dashboard.tsx) — `cd app && npm run dev` → http://localhost:5173/dashboard.html |
| 11 · CPI и composable applications | Приложение, взаимодействующее с несколькими программами | vault → Token Program, System Program, Raydium CLMM (→ Token / Token-2022 / Memo) |
| 12 · Security & Exploit Lab | Уязвимая программа → exploit → исправление | [`security-lab/README.md`](security-lab/README.md), программа [`programs/security_lab`](programs/security_lab/src/lib.rs), тесты [`tests/security_lab.ts`](tests/security_lab.ts) |
| 13 · RWA, Stablecoins и платежи | Проект stablecoin-платежей + прототип | [`rwa/README.md`](rwa/README.md) — tKZT на Token-2022 в devnet |
| 14 · Capstone | Финальный продукт | Liquidity Vault + веб-интерфейс |
| 15 · Demo Day | Презентация и live demo | [`DEMO.md`](DEMO.md) |

---

## Схема аккаунтов

```mermaid
flowchart TB
  subgraph prog["Программа liquidity_vault"]
    VS["VaultState (PDA)<br/>seeds: vault, deposit_mint<br/>admin, mints, хранилища, pool, position_nft"]
    AUTH["authority (PDA, без данных)<br/>seeds: authority, vault_state<br/>подписывает за vault"]
    UA["UserAccount (PDA)<br/>seeds: user, vault_state, user<br/>deposited / withdrawn"]
  end
  SM["share_mint (PDA)<br/>mint authority = authority"]
  DV["deposit_vault (PDA, token A)<br/>owner = authority"]
  SV["second_vault (PDA, token B)<br/>owner = authority"]
  NFT["NFT позиции Raydium<br/>владелец = authority"]
  POOL["Raydium CLMM pool (devnet)"]

  VS --> AUTH
  AUTH -- mint_to --> SM
  AUTH -- владеет --> DV
  AUTH -- владеет --> SV
  AUTH -- владеет --> NFT
  NFT --> POOL
  UA -. "1 на пользователя" .-> VS
```

| Аккаунт | Seeds | Кто владеет / подписывает | Что хранит |
|---|---|---|---|
| `VaultState` | `["vault", deposit_mint]` | программа | admin, deposit/share/second mint, хранилища, pool, NFT позиции, total_deposited |
| `authority` | `["authority", vault_state]` | **только программа** (`invoke_signed`) | ничего — это «подпись» vault; держит SOL на rent позиции |
| `share_mint` | `["share_mint", vault_state]` | mint authority = `authority` | share-токен (decimals как у A) |
| `deposit_vault` | `["deposit_vault", vault_state]` | owner = `authority` | токены A |
| `second_vault` | `["second_vault", vault_state]` | owner = `authority` | токены B (неделя 12+) |
| `UserAccount` | `["user", vault_state, user]` | программа | сколько пользователь внёс / вывел |

Почему `authority` — отдельный PDA без данных: он должен уметь **платить rent** за аккаунты позиции
Raydium (System Program разрешает переводить SOL только с аккаунтов без данных) и одновременно
быть владельцем хранилищ и NFT. Admin пополняет его SOL прямо в `open_clmm_position` (`fund_lamports`).

## Инструкции программы

| Инструкция | Кто | Что делает |
|---|---|---|
| `initialize_vault` | admin | создаёт VaultState, share_mint, deposit_vault |
| `open_user_account` | пользователь | создаёт свою карточку |
| `deposit(amount)` | пользователь | считает share → `transfer` A в vault (подпись пользователя) → `mint_to` share (подпись PDA) |
| `withdraw(shares)` | пользователь | считает долю → `burn` share (подпись пользователя) → `transfer` A из vault (подпись PDA) |
| `set_pool` | admin | подключает CLMM-пул (проверяет, что в нём есть токен A), создаёт second_vault |
| `swap(amount_in, min_out, sell_deposit)` | admin | CPI `swap_v2` в Raydium от имени PDA, + своя проверка `received ≥ min_out` |
| `open_clmm_position(...)` | admin | CPI `open_position_v2`: оба токена из хранилищ vault → позиция, NFT у PDA |
| `collect_fees` | admin | CPI `decrease_liquidity_v2(0)` — забрать только комиссии |
| `close_clmm_position(min0, min1)` | admin | CPI `decrease_liquidity_v2(всё)` + `close_position`, с минимумами (slippage) |

**Правило расчёта share** (`math.rs`, есть unit-тесты):
- первый вкладчик: `shares = amount`;
- дальше: `shares = amount × total_shares ÷ total_assets` (округление вниз — в пользу vault);
- вывод: `amount = shares × total_assets ÷ total_shares`.

**Упрощение учебной версии** (как в методичке): пока средства в позиции или во втором токене,
`deposit` и `withdraw` запрещены (`PositionOpen` / `SecondTokenNotEmpty`) — иначе цену share нельзя
посчитать честно. Перед выводом admin закрывает позицию и делает `swap --all --back`.

---

## Как запустить

### 0. Инструменты (Windows → WSL Ubuntu)

Anchor под Windows работает плохо, поэтому сборка — в WSL:

```powershell
wsl --install -d Ubuntu-24.04
```

Внутри Ubuntu: Rust 1.86, Solana CLI 2.1.21 (Agave), Anchor CLI 0.31.1, Node 22:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
sh -c "$(curl -sSfL https://release.anza.xyz/v2.1.21/install)"
cargo install --git https://github.com/coral-xyz/anchor --tag v0.31.1 anchor-cli --locked
solana-keygen new -o ~/.config/solana/id.json   # кошелёк живёт в WSL, не в репозитории
solana config set --url devnet && solana airdrop 2
```

> Если `anchor build` ругается на `edition2024`: lock-файл должен быть собран под rustc 1.79
> (platform-tools Solana 2.1): `CARGO_RESOLVER_INCOMPATIBLE_RUST_VERSIONS=fallback cargo generate-lockfile`.

### 1. Сборка и тесты (localnet, недели 8–10)

```bash
yarn install            # или npm install
anchor build
cargo test -p liquidity-vault --lib   # unit-тесты math.rs
anchor test             # tests/vault.ts + tests/security_lab.ts на локальном валидаторе (15 тестов)
```

### 2. Деплой в devnet

```bash
anchor deploy --provider.cluster devnet
```

### 3. Сценарий по неделям (devnet)

Все скрипты пишут публичные адреса и подписи транзакций в `scripts/devnet-state.json`.
Переменные: `ANCHOR_WALLET` (путь к кошельку), `RPC_URL` (по умолчанию api.devnet.solana.com).

```bash
npm run w8:init                      # токен A, vault, карточка
npm run w9:deposit -- --amount 1000
npm run w10:withdraw -- --shares 200
npm run w11:tokens                   # токены A и B, по 1 000 000 себе
npm run w11:pool -- --price 1        # CLMM-пул A/B в Raydium devnet
npm run w11:position -- --range 10   # ручная позиция ±10% со своего кошелька
npm run w12:set-pool
npm run w12:swap -- --amount 500     # A→B, минимум = ожидаемое − 1%
npm run w12:swap -- --amount 50 --fail   # специально отклонённый из-за slippage
npm run w13:open -- --range 5        # позиция vault ±5%
npm run w13:traffic -- --swaps 6 --amount 500   # обмены с другого кошелька → комиссии
npm run w13:collect
npm run w13:close
npm run w12:swap -- --all --back     # B → A, теперь пользователи могут выводить
npm run status
```

Ребалансировка: `npm run w13:traffic -- --push 20000` (большой обмен уводит цену за диапазон) →
`w13:close` → `w12:swap` (выровнять пропорцию) → `w13:open` вокруг новой цены.

### 4. Веб-интерфейс (неделя 14)

```bash
cd app
npm install
npm run dev        # копирует IDL и адреса из target/ и scripts/, открывает http://localhost:5173
```

Для локального валидатора: `cp .env.example .env.local` (там `VITE_RPC_URL=http://127.0.0.1:8899`),
в кошельке выбрать custom RPC `http://127.0.0.1:8899`. Для devnet — удалить `.env.local`.

Phantom или Solflare → переключить на **devnet**. Пользователь видит баланс, свои share и их
стоимость, «Внести» / «Вывести» и ссылку на транзакцию в Explorer. Если подключён кошелёк
администратора, появляется панель: обмен, открыть/закрыть позицию, собрать комиссии.

---

## Результаты в devnet

Все адреса и подписи — также в `scripts/devnet-state.json`. Ссылки ведут в Solana Explorer (devnet).

| Что | Адрес |
|---|---|
| Программа | [`BtVPg6QESSwC4MBzWLYmwQsqK9ux4isyypX2RboUDuer`](https://explorer.solana.com/address/BtVPg6QESSwC4MBzWLYmwQsqK9ux4isyypX2RboUDuer?cluster=devnet) |
| Токен A (депозитный) | [`BKYCbWsRhUqUBescSoGn2dJ3nJTffJpvcqr1DRue13z8`](https://explorer.solana.com/address/BKYCbWsRhUqUBescSoGn2dJ3nJTffJpvcqr1DRue13z8?cluster=devnet) |
| Токен B | [`6SKfqkkpFgDquYESaZWgHHTDuxySmL2SX7j8JaswtUsE`](https://explorer.solana.com/address/6SKfqkkpFgDquYESaZWgHHTDuxySmL2SX7j8JaswtUsE?cluster=devnet) |
| VaultState | [`A3avaRMHCbipxyw2jajvxEab3Qp3EdP4LK4BgCBSdWtc`](https://explorer.solana.com/address/A3avaRMHCbipxyw2jajvxEab3Qp3EdP4LK4BgCBSdWtc?cluster=devnet) |
| PDA authority | [`CxK7SMFHcv6b2MwSG2eDBQpJD243vfFGhyEKqDGbTLgU`](https://explorer.solana.com/address/CxK7SMFHcv6b2MwSG2eDBQpJD243vfFGhyEKqDGbTLgU?cluster=devnet) |
| share_mint | [`Bn6ff89gapyyg23NDUpTBb5v3XG2pnWaFdbeWFRvX9B`](https://explorer.solana.com/address/Bn6ff89gapyyg23NDUpTBb5v3XG2pnWaFdbeWFRvX9B?cluster=devnet) |
| deposit_vault | [`Cc1fVCBboZ32hnTM1V1coeYVxqhzv16PDNcEH8bYiD3U`](https://explorer.solana.com/address/Cc1fVCBboZ32hnTM1V1coeYVxqhzv16PDNcEH8bYiD3U?cluster=devnet) |
| second_vault | [`EjVyr9n8YorzY7mc8VNABFfQphiUG6nLWQ2kzcgLv2Yp`](https://explorer.solana.com/address/EjVyr9n8YorzY7mc8VNABFfQphiUG6nLWQ2kzcgLv2Yp?cluster=devnet) |
| CLMM-пул Raydium (fee 0.25%, tickSpacing 60) | [`CSWmAwNr5t2qd3G4tBmXspPZ2dHjb6GsytyQFwBtS7SQ`](https://explorer.solana.com/address/CSWmAwNr5t2qd3G4tBmXspPZ2dHjb6GsytyQFwBtS7SQ?cluster=devnet) |
| Ручная позиция (нед. 11), NFT | [`4iKqRhfyPUYza8tReamp6EsS1hHU92EMsQrVWLg6759g`](https://explorer.solana.com/address/4iKqRhfyPUYza8tReamp6EsS1hHU92EMsQrVWLg6759g?cluster=devnet) |

| Неделя | Что произошло | Транзакция |
|---|---|---|
| 8 | Vault создан (настройки, share-mint, хранилище) | [5QLD2X…](https://explorer.solana.com/tx/5QLD2XQVj3VQnjrHmegQMeoXkMAx6j6XmGbNcFwFVkTMnni1Tz43NZJnfq2pnszvKrQqkcyLUiEXbVKCr3qnadXn?cluster=devnet) |
| 8 | Карточка пользователя | [3PgtwN…](https://explorer.solana.com/tx/3PgtwNgMKZ6v7PR17omkiWTUicnXUzfWi6FEQzL5eDutvdDkDmAVF7EnnkKiiHojXNaTN1yhWuVwJ4xZquoguKPr?cluster=devnet) |
| 9 | Депозит 1000 A → 1000 share (1:1) | [2pz58X…](https://explorer.solana.com/tx/2pz58XkPAn2ZXVvZfmLxCv9Vq9v4DFHQseTrJzVLNqHi5yfnD6XdWKntoer2FmvkHyZZMG3HzikFubuCochAYx66?cluster=devnet) |
| 10 | Вывод 200 share → 200 A (Inner: `Burn` + `Transfer` от PDA) | [5sABQS…](https://explorer.solana.com/tx/5sABQSoFkodUd1YHw7bP6phHJpA1ZxbXf3zXxZP83J4pfqz2KX2uWU3YhZcppZRcE7t5SJ3rcHkHmtiAuCTLwE3S?cluster=devnet) |
| 11 | CLMM-пул A/B, начальная цена 1.0 | [v7CZ3A…](https://explorer.solana.com/tx/v7CZ3ALeWcxDvR6n7Td9DkFS3nAp6XBuSDFRoBmWVoc2Ut4vP4trDTM8EzCEQhzcs77rXyKaCYDK9qtnHwXzz5L?cluster=devnet) |
| 11 | Ручная позиция ±10% (0.8976 … 1.0942, тики −1080 … 900), 20 000 A | [j7sYoc…](https://explorer.solana.com/tx/j7sYocFY16aUk5pT8S7bDPK2xb8fyEqqcKLBHrfzCeMeuwpb6eiFE3RzTPMTHZnf2zFvceSMR7E3KVpD6UxQG8h?cluster=devnet) |
| 12 | Пул подключён к vault, создан second_vault | [64XNmM…](https://explorer.solana.com/tx/64XNmM29jJYacavjRepY4NZHZgueY5kZiM583JsMPbRSAot6AUvVhZNorhB7XurJjsyiE9ApzuRijpFxb61896nx?cluster=devnet) |
| 12 | Swap vault 2000 A → 1986.28 B (минимум 1966.42); цена пула 1.000000 → 1.008797 (A за 1 B) | [5dNdb3…](https://explorer.solana.com/tx/5dNdb3pfML9gWWHbGwL9cQfRxJbE6EwuFZa8tSUxvkpsgfZLX3PgQZRfFzz5n6nVbcBbPCuGwzsFN7Ygw2eruPiF?cluster=devnet) |
| 12 | **Отклонённый** swap: минимум на 5% выше ожидаемого → Raydium `TooLittleOutputReceived` (6018) | [23VTh9…](https://explorer.solana.com/tx/23VTh9mBifi1TLnWeUfE4LJegauJFQ3LHrUidLKWq9GGsMVMRUzThduJW1q8Dw9GmYgnt2seq6eoJgqFH2URZthp?cluster=devnet) |
| 13 | Позиция vault ±5% (тики −480 … 540), ~1966 B + ~2482 A, NFT у PDA | [2uzsAo…](https://explorer.solana.com/tx/2uzsAotRq2LLFEqVAbt569t3eGCjooVwH7xi7nimMLkrGQ1ZgTHQJy5AaAfq5o1ei8sR8AmYdyTJg6oEurdvcFC3?cluster=devnet) |
| 13 | 6 обменов по 3000 с другого кошелька, затем **сбор комиссий: +3.0746 A и +3.0746 B** | [44SPUd…](https://explorer.solana.com/tx/44SPUdh1oRrhh6yyPGz1PSf1yyd4nSFGZpN7j9DksjFWYi8j19wszt6SqqTEF5uNVR7zrMUXWnjnD8yKh23SycUv?cluster=devnet) |
| 13 | Закрытие позиции: вернулось 2461.07 A + 1986.83 B | [2i7r3L…](https://explorer.solana.com/tx/2i7r3LrdHZq27htqpbSZUen78pLCU9oaeX2ZtJLFDgVUjfbXBgshPumBreYd4XTNFE6ryJMuAo6zwtvscnkaUoMW?cluster=devnet) |
| 13 | Весь B (2009.77) обменян обратно в A | [LKhLwP…](https://explorer.solana.com/tx/LKhLwPN9ohEXz8iD8h7wYxv6VBWw9tTte1jWFzxnrY1NgfL3NvQ18nJ3kR82e5f6zfN1sMcgvXNwM3JVHEhpYjx?cluster=devnet) |
| итог | Пользователь сжёг 5800 share → получил 5795.02 A (цена share 0.99914) | [3CN1RK…](https://explorer.solana.com/tx/3CN1RKUhHnYUUyrFY4A7Y5pkd1iXxHiDtZgV7cMv2uX4LSmKKQHrUYpPgpfktfXzbF5W86ntgpdk21vJG8FuAfqp?cluster=devnet) |

После сценария в vault снова внесено 500 A — чтобы веб-интерфейс показывал живые данные.

**Доход и затраты.** Позиция vault заработала **≈6.15 токенов комиссий** (3.07 A + 3.07 B) на ~4450
размещённых. Но два собственных обмена vault (2000 A → B и обратно) стоили ≈ 2 × 0.25% и сдвигали цену,
поэтому итоговая цена share — 0.99914: комиссии почти, но не полностью перекрыли затраты на ребалансировку.
Это и есть главный вопрос стратегии: доход от комиссий должен быть больше стоимости обменов и
переставления диапазона. С большим трафиком через диапазон (`w13:traffic -- --swaps 40`) цена share > 1.

**Почему пул «A за 1 B».** Raydium упорядочивает токены пула по адресу: здесь token0 = B, token1 = A,
поэтому цена пула выражена как «A за 1 B». Программа vault это учитывает (`order_by_pool`).

### Ребалансировка (неделя 13, devnet)

Второй прогон: в vault 500 A от пользователя.

| Шаг | Что произошло | Транзакция |
|---|---|---|
| 1 | Swap 250 A → 249.37 B, чтобы были оба токена | [TgxBUH…](https://explorer.solana.com/tx/TgxBUH6KVeYN3qKFAtzn27Pa9nRcM4B1G2mZsyTNdQ1b1iYbox43WtSQzDwxRzVAF5D6nZTjmtQTjKdMfpF1FwR?cluster=devnet) |
| 2 | Позиция ±5%: 0.9474 … 1.0492 (тики −540 … 480), цена 1.0006 | [i3gQ5W…](https://explorer.solana.com/tx/i3gQ5WLsxosxrsJ9bBo4Y7AXwKmfffbrmQ9frnZzPhTeYCYL2WNWfy7eRmohtNd84sVwQnf3iQr7J1wkVqJCyuY?cluster=devnet) |
| 3 | Крупный обмен 15 000 с другого кошелька: цена 1.0006 → **1.0665** — выше верхней границы (тик 643 > 480), позиция перестала зарабатывать | [5bEfqf…](https://explorer.solana.com/tx/5bEfqfvdp8bYAr6xzWxosinkeN8ZZjQmt7HkwJ4wotwnM1rQG883BL7REAw7ebD689sdWB3TQRDnTeQ9S76U8kEg?cluster=devnet) |
| 4 | Закрытие старой позиции: вернулось **468.78 A и 0 B** — выше диапазона позиция целиком в token1 (здесь это A) | [2DjSzn…](https://explorer.solana.com/tx/2DjSznELWxnbrLnYvBEHm2Egrd8vGh7m6Np3NNvB1LYfQvpKfxVjT9wrYDxfEqdu1x5ovPZ1E2FVh1Vne8VYWBLU?cluster=devnet) |
| 5 | Swap 100 A → 93.51 B — снова два токена для новой позиции | [546KTf…](https://explorer.solana.com/tx/546KTfruufafWHxos24K8zRDjiuAKfaEUjQz4L3fPfWF61YJcwsEJQriLaWj2gmZ5A32BLWaNUjzC2cCya7KT7P9?cluster=devnet) |
| 6 | **Новая позиция вокруг новой цены** ±5%: 1.0121 … 1.1140 (тики 120 … 1080, текущий 647) | [3ygTcV…](https://explorer.solana.com/tx/3ygTcVmokdiN2Ei316J3AHVDYpXVsLBat6i2pkJuEy1SpeNgsLkE7ZwHRtUHE1tW4M5E9mjrGin6aG27MmSeJC9D?cluster=devnet) |
| 7 | Закрытие (для вывода пользователей): 164.03 A + 126.10 B | [3WVRjL…](https://explorer.solana.com/tx/3WVRjLWdp7phhi1Ewv4NFWnLoWpszXck9Kx2UENMFmFi6YoZ6ZKZ8bhdSFutLmjfwCBLcJHvPLsq9vEzM27yZm2P?cluster=devnet) |
| 8 | Весь B → A: 127.37 B → ~135.5 A | [PPyMyf…](https://explorer.solana.com/tx/PPyMyfjhXtTEu5fxEK3ocLR1o9JkKxpdj2tLP88KfwbCfPVZTCWKypGNNG9jGASy5fuPUW6itGdd3yLPaonFz9m?cluster=devnet) |

**Итог:** в vault 506.79 A на 500 share — **цена share 1.0136 A (+1.36%)**. Крупный обмен прошёл через
диапазон vault: позиция взяла комиссию 0.25% с той части обмена, что прошла через её ликвидность, и
продала B по растущей цене. Это и есть «работа» денег: доход увеличил котёл, а share-токены
пользователей подорожали без выпуска новых.

**Неделя 11 — почему ±10%.** Цена тестового пула двигается только от наших обменов, поэтому ±10% хватает,
чтобы позиция оставалась в диапазоне на всех демо-обменах, а ликвидность при этом намного
концентрированнее, чем «от 0 до ∞». Для позиции vault (нед. 13) выбрано ±5% по правилу из методички:
уже — больше комиссий на единицу ликвидности, но чаще нужна ребалансировка.

### Локальный прогон (без devnet SOL)

Тот же сценарий можно прогнать на **локальном валидаторе с настоящей программой Raydium CLMM,
склонированной из devnet** (`scripts/localnet-validator.sh`). Адреса — в `scripts/localnet-state.json`.

```bash
bash scripts/localnet-validator.sh                     # в WSL, отдельный терминал
export RPC_URL=http://127.0.0.1:8899
solana airdrop 100 --url $RPC_URL
npm run w8:init  # … дальше те же команды, что в разделе «Сценарий по неделям»
```

Devnet SOL: faucet https://faucet.solana.com (с GitHub — больше лимит) или
`scripts/get-devnet-sol.sh` (Proof-of-Work faucet, нужен ~0.01 SOL на комиссии).

<details>
<summary>Результаты локального прогона</summary>

| Что | Адрес / транзакция (localnet + Raydium из devnet) |
|---|---|
| Программа | `BtVPg6QESSwC4MBzWLYmwQsqK9ux4isyypX2RboUDuer` |
| Токен A (депозитный) | `9FMtCdsyNv8ZMPP8zHBNsjyY3kV9cmBCNFvsJniMb6Fg` |
| Токен B | `F2Ph6G84fV41huMZ97EqkzxD2n1dkz8wECQVD4HsHMmg` |
| VaultState | `7TUqk51zHsGF9z4UDeusHpHPp4Qx6pUNrX55PcjW4mYs` |
| PDA authority | `4K7VpgADNXpVoC6PUPjkhdP7bZH95twAiKFt2XRED3mN` |
| share_mint | `Ada1dDKi9KmTEaWFsEQqqWUi9KfLv5uMH4yvUybV1Dou` |
| deposit_vault / second_vault | `6ESxJfP8Hjr3njzdy4WjoveNoNjMW39yYkkWTfpMBZVT` / `2RCj1LAA9w6z6mhkR9orgmv93n4YUaMpuu1gohQmV9JN` |
| CLMM-пул (fee 0.25%, tickSpacing 60) | `5sgH8g8GKrbTgSGdnRWLPtJmuWjSZWenUw92i8GhUpVE` |

### Что получилось по неделям

| Неделя | Результат |
|---|---|
| 9 | Депозит 1000 A → 1000 share (первый вкладчик 1:1) |
| 10 | Вывод 200 share → 200 A; в Inner Instructions: `Burn` (подпись пользователя) и `Transfer` (подпись PDA) |
| 11 | Пул создан по цене 1.0; ручная позиция ±10% (0.8976 … 1.0942, тики −1080 … 900), 100 000 A |
| 12 | Swap vault 2000 A → 1993.25 B (минимум 1973.32), цена пула 1.000000 → 0.998247. Swap с минимумом +5% к ожидаемому **отклонён** Raydium (slippage) |
| 13 | Позиция vault ±5%: 0.9474 … 1.0429 (тики −540 … 420), положили ~1659 A + ~1973 B. 6 обменов по 3000 с другого кошелька → **комиссии +0.6163 A и +0.6163 B**. Закрытие вернуло 1658.16 A + 1974.20 B, затем весь B обменян обратно в A |
| итог | Пользователь сжёг 5800 share и получил 5791.20 A (цена share 0.9985) |

**Почему share подешевел, а не подорожал.** Vault дважды заплатил комиссию пула 0.25% за свои обмены
(~2000 A туда и обратно ≈ 10 A), а заработал только ~1.2 A комиссий: трафик в тестовом пуле маленький,
а доля vault в ликвидности около цены — малая (рядом лежит ручная позиция на 100 000 A). Это честная
иллюстрация главного риска стратегии: доход от комиссий должен перекрывать затраты на ребалансировку.
С бо́льшим трафиком (`w13:traffic -- --swaps 40 --amount 20000`) или меньшей ручной позицией цена share растёт.

**Неделя 11 — почему ±10%.** Цена тестового пула двигается только от наших обменов, поэтому ±10% хватает,
чтобы позиция оставалась в диапазоне на всех демо-обменах, и при этом ликвидность заметно
концентрированнее, чем «от 0 до ∞». Для позиции vault выбрано ±5% — уже, значит больше комиссий на
единицу ликвидности, но чаще нужна ребалансировка.

</details>

## CPI в транзакции вывода (неделя 10)

Откройте транзакцию `withdraw` в Explorer → **Inner Instructions**:
1. `Token Program: Burn` — сжигаются share; authority = пользователь (его подпись «пробрасывается» в CPI).
2. `Token Program: Transfer` — из `deposit_vault` пользователю; authority = PDA `authority`, подписанный
   программой через `invoke_signed` с seeds `["authority", vault_state, bump]`.

В транзакциях swap/позиции видна цепочка глубже: `liquidity_vault → Raydium CLMM → Token Program`.

---

## Проверьте себя — ответы

**Нед. 8.** *Почему share выпускает программа?* Mint authority share-токена — PDA, у которого нет
приватного ключа, поэтому никто, включая admin, не может «напечатать» себе долю.
*Что такое PDA?* Адрес, выведенный из seeds и id программы так, что он не лежит на кривой ed25519 —
закрытого ключа не существует; «подписать» за него может только программа-владелец.
*Как найти карточку?* `findProgramAddress(["user", vault_state, user_pubkey], program_id)`.

**Нед. 9.** *Почему поздний вкладчик получает меньше share?* Доход увеличил `total_assets`, а share
не выпускались — каждый share стал стоить дороже (пример 110 → 100 покрыт тестом).
*Почему перевод подписывает пользователь, а mint — программа?* Двигаются токены пользователя →
нужна его подпись; mint authority share — PDA → подписывает программа.

**Нед. 10.** *CPI* — вызов одной программы из другой; vault сам не двигает токены, а просит Token
Program. Пользователь подписывает burn своих share, программа подписывает transfer из хранилища.
Admin не может забрать токены: владелец хранилища — PDA, а в программе нет инструкции, которая
переводила бы токены на произвольный адрес.

**Нед. 11.** CLMM — ликвидность работает только в выбранном диапазоне цен, поэтому даёт больше
комиссий с тех же денег. Вне диапазона позиция целиком в одном токене и не зарабатывает. Узкий
диапазон — больше комиссий, но цена чаще выходит → нужно чаще переставлять.

**Нед. 12.** Slippage — разница между ожидаемой и фактической ценой; защищаемся минимумом
(`min_amount_out`): Raydium и наша программа откатят обмен, если получено меньше. Мало ликвидности
около цены → обмен «проходит» больше тиков → цена сдвигается сильнее. Обмен подписывает программа,
потому что токены лежат на PDA.

**Нед. 13.** Соотношение токенов зависит от положения цены в диапазоне: у нижней границы позиция
почти вся в A, у верхней — в B. Если цена выше верхней границы, позиция целиком в токене B (token1)
и не зарабатывает. Ребалансировка — закрыть позицию и открыть новую вокруг текущей цены; делает admin.

**Demo Day.** *На чём vault зарабатывает?* На комиссиях обменов (fee tier пула), которые платят трейдеры,
проходящие через диапазон позиции vault.

---

## Безопасность и ограничения учебной версии

- Admin может только обменивать и управлять позицией; выводить токены на свой адрес программа не умеет.
- Все CPI в Raydium подписывает PDA; адрес программы Raydium проверяется (`address = raydium_clmm_cpi::ID`),
  пул — `has_one = pool`, остальные аккаунты пула проверяет сам Raydium.
- Одна позиция за раз; пул задаётся один раз; поддерживается классический SPL Token (не Token-2022).
- Нет защиты от «inflation attack» первого депозита и нет автоматического выхода из позиции при выводе —
  хорошие темы для бонуса.

## Команда

| Участник | Что сделал |
|---|---|
| Мухаммаддин Тураұлы | Весь проект (индивидуально): программа на Anchor — vault, share-токены, депозит/вывод, CPI в Raydium CLMM (swap, открытие позиции, сбор комиссий, закрытие); тесты; скрипты по неделям 8–13 и прогон в devnet (пул, обмены, позиция, ребалансировка); веб-интерфейс с панелью администратора и RPC-дашборд; Security Lab (2 уязвимости, эксплойты, исправления); tKZT — проект stablecoin-платежей на Token-2022; README и сценарий Demo Day |

Стек: Anchor 0.31.1 · Solana 2.1 · [raydium-clmm-cpi](https://github.com/raydium-io/raydium-cpi/tree/anchor-0.31.1) · Raydium SDK v2 · React + Vite + wallet-adapter.

# Liquidity Vault — учебный DeFi-vault на Solana (недели 8–14)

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
anchor test             # tests/vault.ts на локальном валидаторе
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

## Результаты прогона

### Где запускалось

Деплой в devnet ждёт devnet SOL (faucet ограничивает airdrop). Поэтому весь сценарий недель 8–13
прогнан на **локальном валидаторе с настоящей программой Raydium CLMM, склонированной из devnet**
(`DRayAUgE…`, AMM-конфиги и Metaplex — `scripts/localnet-validator.sh`). Это тот же байткод Raydium,
что в devnet, и те же CPI. Адреса и подписи — в `scripts/localnet-state.json`.

```bash
bash scripts/localnet-validator.sh                     # в WSL, отдельный терминал
export RPC_URL=http://127.0.0.1:8899
solana airdrop 100 --url $RPC_URL
npm run w8:init  # … дальше те же команды, что в разделе «Сценарий по неделям»
```

Для devnet: пополните кошелёк (`solana address`) на ~5 SOL через https://faucet.solana.com,
затем `anchor deploy --provider.cluster devnet` и те же скрипты без `RPC_URL` — они запишут
адреса в `scripts/devnet-state.json`.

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
| | |

Стек: Anchor 0.31.1 · Solana 2.1 · [raydium-clmm-cpi](https://github.com/raydium-io/raydium-cpi/tree/anchor-0.31.1) · Raydium SDK v2 · React + Vite + wallet-adapter.

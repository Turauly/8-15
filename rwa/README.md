# RWA / Stablecoin: tKZT — тенге-стейблкоин для трансграничных переводов (силлабус, неделя 13)

> Задание: спроектировать реальный blockchain-продукт — RWA, stablecoin payment, tokenized asset
> или cross-border payment. Ниже — дизайн продукта и рабочий прототип на Token-2022 в devnet.

## 1. Проблема

Трудовые мигранты и малый бизнес регулярно переводят деньги между Казахстаном и соседними
странами (Узбекистан, Кыргызстан, Россия). Сейчас это:

- **дорого** — комиссия перевода + спред при конвертации валют;
- **медленно** — от минут до нескольких рабочих дней, переводы не работают в выходные;
- **непрозрачно** — отправитель не видит, где деньги и сколько получит получатель.

## 2. Решение

**tKZT** — стейблкоин, обеспеченный тенге 1:1 на счёте банка-эмитента. Перевод между
кошельками на Solana занимает секунды и стоит доли цента сетевой комиссии. Получатель
либо тратит tKZT у мерчантов, либо погашает их в фиат у партнёра в своей стране.

| | Банковский перевод | tKZT на Solana |
|---|---|---|
| Время | минуты – дни | ~1–2 секунды (финальность) |
| Работа 24/7 | нет | да |
| Комиссия | фиксированная + спред | 0.10% (макс. 500 ₸) + ~0.00001 SOL |
| Прозрачность | статус у банка | любая транзакция видна в Explorer |

## 3. Участники

- **Эмитент** (лицензированная организация) — выпускает и погашает tKZT, проводит KYC, хранит резерв.
- **Пользователь-отправитель** — вносит тенге, получает tKZT, отправляет перевод.
- **Получатель / мерчант** — принимает tKZT, погашает в фиат через партнёра.
- **Партнёр по выдаче** (обменник, банк в стране получателя) — on/off-ramp.
- **Аудитор** — ежемесячно подтверждает резерв (proof of reserves).

## 4. Архитектура на Token-2022

Отдельная программа не нужна — все бизнес-правила реализуются **расширениями Token-2022**,
которые проверяет сам Token Program (их нельзя обойти никаким клиентом):

| Требование продукта | Расширение Token-2022 | Как работает |
|---|---|---|
| Только KYC-пользователи | **DefaultAccountState = Frozen** | Любой новый счёт создаётся замороженным; эмитент размораживает (`thaw`) после KYC |
| Доход протокола | **TransferFee** (10 bps, макс. 500 tKZT) | Комиссия удерживается на счёте получателя, эмитент собирает её `withdrawWithheld` |
| Санкции / решение суда | **PermanentDelegate** + freeze authority | Эмитент может заморозить счёт и изъять токены по предписанию регулятора |
| Название, тикер в кошельках | **MetadataPointer + TokenMetadata** | Метаданные хранятся прямо в mint-аккаунте, без Metaplex |
| Выпуск под резерв | mint authority = эмитент | Выпуск только после поступления тенге на резервный счёт |
| Погашение | `burn` | Токены сжигаются при выплате фиата → supply всегда = резерв |

```mermaid
sequenceDiagram
  participant S as Отправитель (КЗ)
  participant I as Эмитент tKZT
  participant R as Получатель
  participant P as Партнёр по выдаче
  S->>I: KYC + 100 000 ₸ на резервный счёт
  I->>S: thaw счёта, mint 100 000 tKZT
  S->>R: transfer 25 000 tKZT (комиссия 0.1% удерживается)
  R->>P: 10 000 tKZT
  P->>I: погашение
  I-->>P: 10 000 ₸ (burn 10 000 tKZT)
  I->>I: withdrawWithheld — сбор комиссий
```

## 5. Прототип в devnet

Скрипт [`rwa/prototype.ts`](prototype.ts) (`npx ts-node rwa/prototype.ts`) прогоняет весь сценарий.
Результат — [`rwa/devnet-rwa.json`](devnet-rwa.json).

**Mint tKZT:** [`7h69Vsc2HDSSBtHZV836m2xKqzTbMGPiVBzizeMB6d52`](https://explorer.solana.com/address/7h69Vsc2HDSSBtHZV836m2xKqzTbMGPiVBzizeMB6d52?cluster=devnet)
(в Explorer видны расширения TransferFeeConfig, DefaultAccountState, PermanentDelegate, TokenMetadata).

| Шаг | Что произошло | Транзакция |
|---|---|---|
| 1 | Mint с 4 расширениями Token-2022 | [4b66uv…](https://explorer.solana.com/tx/4b66uvQ6VZ4amTTqSqwHyR5TRnGXdKnKAEtSNEecaXsXcTMkrUk76rQNXErN3Z472KDJ77JDvKJ9UyzzasmqhpHF?cluster=devnet) |
| 2 | Метаданные: «Tenge Stablecoin (test)», tKZT | [5EaWD7…](https://explorer.solana.com/tx/5EaWD72wVaNfkBE8wUTY9zkUF7uQm96HBFpsvYMybxKTRXzy4MPrDpALFi557vUXEA25AyifRQfimP2zDBrzDGQh?cluster=devnet) |
| 3 | KYC отправителя: разморозка счёта | [5rfXGE…](https://explorer.solana.com/tx/5rfXGECnytqYtvPAddRDkQKLz1aEo3ywJmiixfv5QVqyXgKe73x3DUUVYwY3PM5FAeVetqK4qzofipBwjTpPgc4N?cluster=devnet) |
| 4 | KYC получателя: разморозка счёта | [4639ZA…](https://explorer.solana.com/tx/4639ZACZzkPTUz3DQTZJzsGgZC9qDNVN4i8n5hDb79g2PBGKVVAMXrKCPbDFw2eJaUiWeWWE1uKrGVjTLU2LAuAy?cluster=devnet) |
| 5 | Выпуск 100 000 tKZT под резерв | [3HCZLL…](https://explorer.solana.com/tx/3HCZLLiPEn8avnzcq8W8Mb4xQU5emTuyoFj5fpgVqcp4t93XXVXCcZEc8JwoVr62tRN8vCbYmzXzdiXus4ynwoCF?cluster=devnet) |
| 6 | Перевод 25 000 tKZT, комиссия 25 tKZT удержана | [2xi6jT…](https://explorer.solana.com/tx/2xi6jTyGeRxfXpKRygDXHqRfbNWraU59Cgw5AwZULFtYV1Zg59gx7UuyEcfsEUJ2syj5BFHx4idsGswpuDqsGfYs?cluster=devnet) |
| 7 | **Перевод на счёт без KYC — отклонён** (счёт заморожен) | [58XRtw…](https://explorer.solana.com/tx/58XRtwyESuDKHNi1M6T9yxnJm6rxQVSUvhNXMrTHQNb6oH8KiiCyxWRJaQFdte1VD6Un8nLoc9zYseuFuVZQT1xD?cluster=devnet) |
| 8 | Эмитент собрал комиссии: 25 tKZT | [4BCtTv…](https://explorer.solana.com/tx/4BCtTvDELCiYN3xm2aQsDLK1ULJpyzsgaKCBXaBz8Pv2SaxUDTfCP6ZAGnBzt9QuofSHqe5Dtifi2MG8Yr9TeH86?cluster=devnet) |
| 9 | Погашение 10 000 tKZT в фиат (burn) | [3UKixE…](https://explorer.solana.com/tx/3UKixEXodNBq2H87uJmZcGsdGgLQjX4uKPaCzMBfmWnajuRPsseGST1eSsBQhhA2dun8fc4rAkz5bfmdZFHG7KTu?cluster=devnet) |

**Итог:** отправитель 75 000 · получатель 14 975 (25 000 − 25 комиссия − 10 000 погашено) ·
эмитент 25 (комиссии) · счёт без KYC 0 · **supply 90 000 = резерв после погашения**.

## 6. Резервы и доверие

- Резерв: тенге на сегрегированном счёте + краткосрочные гособлигации (доход эмитента).
- **Proof of reserves:** ежемесячный отчёт аудитора + публикация `supply` прямо из блокчейна —
  любой может сверить `getTokenSupply(tKZT)` с отчётом.
- Выпуск — только после зачисления фиата, погашение — сжигание до выплаты.

## 7. Регулирование и риски

| Риск | Мера |
|---|---|
| Требования AML/KYC | DefaultAccountState=Frozen: без KYC токены нельзя получить |
| Санкции, судебные решения | freeze + PermanentDelegate (прозрачно описано в оферте) |
| Регуляторный статус | запуск через регуляторную песочницу финансового центра (в Казахстане — МФЦА), лицензия эмитента электронных денег / цифровых активов; при запуске цифрового тенге — интеграция с ним |
| Потеря привязки (depeg) | 100% резерв, погашение 1:1, proof of reserves |
| Компрометация ключа эмитента | multisig (Squads) для mint/freeze authority, лимиты выпуска |
| Централизация | сознательный компромисс ради соответствия закону; все действия эмитента видны в блокчейне |

## 8. Бизнес-модель

- 0.10% с каждого перевода (макс. 500 ₸) — дешевле типичных комиссий за переводы;
- доход от размещения резерва;
- комиссия партнёров по выдаче наличных.

## 9. Что дальше

1. Transfer Hook-программа: дневные лимиты и проверка KYC-уровня при каждом переводе.
2. Мобильный кошелёк с входом по номеру телефона (embedded wallet), газ оплачивает эмитент.
3. Пул tKZT/USDC в Raydium — конвертация в другие валюты on-chain (переиспользование Liquidity Vault).
4. Multisig на все полномочия эмитента и ежемесячный proof of reserves.

#!/usr/bin/env bash
# Локальный валидатор с настоящей программой Raydium CLMM, склонированной из devnet.
# Позволяет пройти недели 8–13 целиком без devnet SOL (airdrop на localnet бесконечный).
# Запуск (WSL): bash scripts/localnet-validator.sh
set -e
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
cd "$(dirname "$0")/.."
LEDGER="${LEDGER:-$HOME/lv-ledger}"   # ledger в Linux-ФС: на /mnt/c валидатор слишком медленный

exec solana-test-validator --reset --ledger "$LEDGER" --quiet \
  --url devnet \
  --clone-upgradeable-program DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH \
  --clone CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu \
  --clone F8aaMZVpXaQHk3Qo9BPDhsa7RgpfrfiRsk8L3iXnq3AT \
  --clone FZdkW5jiYsjTnCVqFqPrxrQisQkCYrohd7ArZhoKnM8q \
  --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s \
  --upgradeable-program BtVPg6QESSwC4MBzWLYmwQsqK9ux4isyypX2RboUDuer \
      target/deploy/liquidity_vault.so "$HOME/.config/solana/id.json"

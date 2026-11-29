#!/usr/bin/env bash
# Получить devnet SOL через Proof-of-Work faucet (без CAPTCHA и GitHub).
# Способ рекомендован на faucet.solana.com в разделе «I am an AI Agent».
# Запуск из Windows PowerShell:
#   wsl -d Ubuntu-24.04 -u root -- bash /mnt/c/Users/Asus/PycharmProjects/liquidity-vault/scripts/get-devnet-sol.sh
set -e
source "$HOME/.cargo/env"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"

echo "Кошелёк: $(solana address)"
if ! command -v devnet-pow >/dev/null; then
  echo "Устанавливаю devnet-pow (один раз, несколько минут)..."
  # devnet-pow собран на solana-sdk 1.14 (wasm-bindgen 0.2.86) — компилируется только
  # Rust своего времени, поэтому ставим его lock-файлом и rustc 1.76.
  rustup toolchain install 1.76 --profile minimal
  cargo +1.76 install devnet-pow --locked
fi

echo "Майню devnet SOL до 5.5 SOL — это может занять 10–30 минут. Не закрывайте окно."
cd "$HOME"
devnet-pow mine -d 3 --reward 0.02 --no-infer -t 5500000000 -u https://api.devnet.solana.com

echo
echo "Готово. Баланс: $(solana balance --url devnet)"
echo "Напишите Claude: «болды»"

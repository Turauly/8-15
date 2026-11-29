#!/usr/bin/env bash
# Окружение для сборки в WSL: Rust + Solana + Anchor. Использование: bash scripts/wsl-env.sh <команда...>
source "$HOME/.cargo/env"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
exec "$@"

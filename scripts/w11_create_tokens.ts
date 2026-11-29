/** Неделя 11, шаг 2: второй тестовый токен (B) + доливка токена A. */
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { addr, connection, loadState, main, payer, saveState } from "./common";

const SUPPLY = 1_000_000n * 10n ** 6n;

main(async () => {
  const bal = await connection.getBalance(payer.publicKey);
  console.log(`Кошелёк ${payer.publicKey.toBase58()}: ${bal / 1e9} SOL (faucet: https://faucet.solana.com)`);

  const s = loadState();
  for (const key of ["tokenA", "tokenB"] as const) {
    let mint: PublicKey;
    if (!s[key]) {
      mint = await createMint(connection, payer, payer.publicKey, null, 6);
      saveState({ [key]: mint.toBase58() });
      console.log(`${key} создан:`, mint.toBase58());
    } else {
      mint = new PublicKey(s[key]!);
    }
    const acc = await getOrCreateAssociatedTokenAccount(connection, payer, mint, payer.publicKey);
    if (acc.amount < SUPPLY / 2n) await mintTo(connection, payer, mint, acc.address, payer, SUPPLY);
    console.log(`${key}: ${addr(mint)}`);
  }
});

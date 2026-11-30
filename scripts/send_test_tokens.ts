/**
 * Отправить тестовый токен A (и немного SOL на комиссии) на кошелёк пользователя в devnet,
 * чтобы он мог попробовать «Внести» / «Вывести» в веб-интерфейсе.
 *   npx ts-node scripts/send_test_tokens.ts --to <адрес кошелька> --amount 1000 --sol 0.05
 */
import { getOrCreateAssociatedTokenAccount, transfer } from "@solana/spl-token";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { arg, ata, connection, main, need, payer, tx } from "./common";

main(async () => {
  const to = new PublicKey(arg("to") ?? (() => { throw new Error("укажите --to <адрес>"); })());
  const amount = Number(arg("amount", "1000"));
  const sol = Number(arg("sol", "0"));
  const mint = need("tokenA");

  const dest = await getOrCreateAssociatedTokenAccount(connection, payer, mint, to);
  const sig = await transfer(connection, payer, ata(mint, payer.publicKey), dest.address, payer, BigInt(Math.round(amount * 1e6)));
  console.log(`Отправлено ${amount} токена A → ${to.toBase58()}:`, tx(sig));

  if (sol > 0) {
    const s = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) })),
      [payer],
    );
    console.log(`Отправлено ${sol} SOL:`, tx(s));
  }
});

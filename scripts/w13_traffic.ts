/**
 * Неделя 13, шаг 5: «несколько обменов с другого кошелька», чтобы позиция заработала комиссии.
 * Создаёт временный кошелёк-трейдер, даёт ему SOL и токены и делает N обменов туда-обратно
 * напрямую через Raydium SDK (не через vault).
 *   npm run w13:traffic -- --swaps 6 --amount 500
 *   npm run w13:traffic -- --push 5000      один большой обмен A→B — «сдвинуть цену за диапазон» (ребалансировка)
 */
import { Raydium } from "@raydium-io/raydium-sdk-v2";
import { getOrCreateAssociatedTokenAccount, transfer } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import BN from "bn.js";
import {
  arg,
  ata,
  clmmPoolKeys,
  connection,
  main,
  need,
  payer,
  quoteSwap,
  raydiumFor,
  txVersion,
  tx,
} from "./common";

async function swapAs(raydium: Raydium, pool: PublicKey, inputMint: PublicKey, amountIn: BN) {
  const q = await quoteSwap(pool, inputMint, amountIn);
  const { poolInfo, poolKeys } = await raydium.clmm.getPoolInfoFromRpc(pool.toBase58());
  const { execute } = await raydium.clmm.swap({
    poolInfo,
    poolKeys,
    inputMint,
    amountIn,
    amountOutMin: q.expectedOut.muln(97).divn(100),
    observationId: q.keys.observation,
    ownerInfo: { useSOLBalance: false },
    remainingAccounts: q.remaining.filter((k) => !k.equals(q.keys.bitmapExt)),
    txVersion,
    computeBudgetConfig: { units: 600_000, microLamports: 50_000 },
  });
  const { txId } = await execute({ sendAndConfirm: true });
  return txId;
}

main(async () => {
  const tokenA = need("tokenA");
  const tokenB = need("tokenB");
  const pool = need("pool");

  // Временный трейдер (ключ живёт только в памяти этого процесса).
  const trader = Keypair.generate();
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: trader.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL }),
    ),
    [payer],
  );
  const push = arg("push");
  const amount = Number(push ?? arg("amount", "500"));
  for (const mint of [tokenA, tokenB]) {
    const to = await getOrCreateAssociatedTokenAccount(connection, payer, mint, trader.publicKey);
    await transfer(connection, payer, ata(mint, payer.publicKey), to.address, payer, BigInt(Math.round(amount * 2 * 1e6)));
  }

  const raydium = await raydiumFor(trader);

  const amt = new BN(Math.round(amount * 1e6));
  if (push) {
    const before = (await clmmPoolKeys(pool)).price;
    const sig = await swapAs(raydium, pool, tokenA, amt);
    const after = (await clmmPoolKeys(pool)).price;
    console.log(`Большой обмен: цена ${before.toFixed(6)} → ${after.toFixed(6)}`, tx(sig));
    return;
  }

  const n = Number(arg("swaps", "6"));
  for (let i = 0; i < n; i++) {
    const input = i % 2 === 0 ? tokenA : tokenB;
    const sig = await swapAs(raydium, pool, input, amt);
    console.log(`#${i + 1} ${input.equals(tokenA) ? "A→B" : "B→A"}`, tx(sig));
  }
  console.log("Цена пула сейчас:", (await clmmPoolKeys(pool)).price.toFixed(6));
});

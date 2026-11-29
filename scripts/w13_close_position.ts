/**
 * Неделя 13: закрыть позицию vault — вывести всю ликвидность и комиссии, сжечь NFT.
 *   npm run w13:close -- --slippage 1    минимум = ожидаемое − 1%
 */
import { LiquidityMathUtil, TickUtil } from "@raydium-io/raydium-sdk-v2";
import { SystemProgram } from "@solana/web3.js";
import { arg, connection, cu, main, manageAccounts, need, program, saveState, tx } from "./common";

main(async () => {
  const m = await manageAccounts(need("tokenA"), need("tokenB"));
  const slip = Number(arg("slippage", "1"));

  // Ожидаемые суммы при выводе всей ликвидности → минимум с учётом slippage.
  const exp = LiquidityMathUtil.getAmountsForLiquidity(
    m.keys.sqrtPriceX64,
    TickUtil.getSqrtPriceAtTick(m.pos.tickLower),
    TickUtil.getSqrtPriceAtTick(m.pos.tickUpper),
    m.pos.liquidity,
    false,
  );
  const min0 = exp.amountA.muln(100 - slip).divn(100);
  const min1 = exp.amountB.muln(100 - slip).divn(100);
  const inRange = m.keys.tickCurrent >= m.pos.tickLower && m.keys.tickCurrent < m.pos.tickUpper;
  console.log(`Цена ${inRange ? "внутри" : "ВНЕ"} диапазона. Ожидаем ~${exp.amountA.toNumber() / 1e6} token0, ~${exp.amountB.toNumber() / 1e6} token1`);

  const before = await balances(m.p.depositVault, m.p.secondVault);
  const sig = await program.methods
    .closeClmmPosition(min0, min1)
    .accountsPartial({ ...m.accounts, systemProgram: SystemProgram.programId })
    .remainingAccounts(m.remaining)
    .preInstructions(cu())
    .rpc();
  const after = await balances(m.p.depositVault, m.p.secondVault);
  saveState({ vaultPositionNft: "", txs: { vaultClosePosition: sig } });
  console.log(`Вернулось: ${(after[0] - before[0]) / 1e6} A (депозитный), ${(after[1] - before[1]) / 1e6} B`);
  console.log(tx(sig));
  console.log("Дальше: npm run w12:swap -- --all --back — вернуть B в A, чтобы пользователи могли выводить.");
});

async function balances(...accs: import("@solana/web3.js").PublicKey[]) {
  return Promise.all(accs.map(async (a) => Number((await connection.getTokenAccountBalance(a)).value.amount)));
}

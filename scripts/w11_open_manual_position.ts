/**
 * Неделя 11, шаг 4: вручную (со своего кошелька) открыть позицию вокруг текущей цены,
 * чтобы в пуле появилась ликвидность. Основано на raydium-sdk-V2-demo/src/clmm/createPosition.ts.
 * Пример: npm run w11:position -- --range 10 --amount 100000
 *   --range  ширина диапазона в % от текущей цены (±)
 *   --amount сколько токена A (mintA пула) положить
 */
import BN from "bn.js";
import Decimal from "decimal.js";
import { addr, arg, initRaydium, main, need, rangeTicks, saveState, tx, txVersion } from "./common";

main(async () => {
  const raydium = await initRaydium();
  const poolId = need("pool").toBase58();
  // В новом пуле ещё нет tick arrays, и SDK (0.2.87) падает на Object.values(undefined).
  // Временно делаем Object.values терпимым к undefined только на время этого вызова.
  const ov = Object.values;
  (Object as any).values = (o: any) => (o == null ? [] : ov(o));
  const { poolInfo, poolKeys } = await raydium.clmm.getPoolInfoFromRpc(poolId).finally(() => {
    (Object as any).values = ov;
  });
  const rangePct = Number(arg("range", "10"));
  const amount = Number(arg("amount", "100000"));

  const { mintA, mintB } = poolInfo;
  const r = rangeTicks(new Decimal(poolInfo.price), rangePct, mintA.decimals, mintB.decimals, poolInfo.config.tickSpacing);
  const { tickLower, tickUpper } = r;
  console.log(`Цена пула: ${poolInfo.price} (${mintB.address.slice(0, 4)}… за 1 ${mintA.address.slice(0, 4)}…, т.е. token1 за token0)`);
  console.log(`Диапазон: ${r.priceLower.toFixed(6)} … ${r.priceUpper.toFixed(6)} (тики ${tickLower} … ${tickUpper})`);

  const baseAmount = new BN(Math.round(amount * 10 ** mintA.decimals));
  const { execute, extInfo } = await raydium.clmm.openPositionFromBase({
    poolInfo,
    poolKeys,
    tickLower: Math.min(tickLower, tickUpper),
    tickUpper: Math.max(tickLower, tickUpper),
    base: "MintA",
    ownerInfo: { useSOLBalance: true },
    baseAmount,
    otherAmountMax: baseAmount.muln(10), // запас для slippage
    txVersion,
    computeBudgetConfig: { units: 600_000, microLamports: 100_000 },
  });
  const { txId } = await execute({ sendAndConfirm: true });
  saveState({ manualPositionNft: extInfo.nftMint.toBase58(), txs: { manualPosition: txId } });
  console.log("Позиция открыта, NFT:", addr(extInfo.nftMint));
  console.log(tx(txId));
});

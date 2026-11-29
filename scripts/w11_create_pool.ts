/**
 * Неделя 11, шаг 3: CLMM-пул Raydium из токенов A и B в devnet.
 * Основано на raydium-sdk-V2-demo/src/clmm/createPool.ts.
 * Пример: npm run w11:pool -- --price 1   (цена: сколько B за 1 A)
 */
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import Decimal from "decimal.js";
import { CLMM_PROGRAM_ID, addr, arg, initRaydium, loadState, main, need, saveState, tx, txVersion } from "./common";

const token = (mint: PublicKey, symbol: string) => ({
  chainId: 103,
  address: mint.toBase58(),
  programId: TOKEN_PROGRAM_ID.toBase58(),
  logoURI: "",
  symbol,
  name: `Test ${symbol}`,
  decimals: 6,
  tags: [],
  extensions: {},
});

main(async () => {
  if (loadState().pool) {
    console.log("Пул уже создан:", addr(loadState().pool!));
    return;
  }
  const raydium = await initRaydium();
  const tokenA = need("tokenA");
  const tokenB = need("tokenB");
  const price = new Decimal(arg("price", "1")!);

  const configs = await raydium.api.getClmmConfigs();
  // tickSpacing 60 ≈ комиссия 0.25% — удобно для учебного пула; иначе первый доступный.
  const cfg = configs.find((c) => c.tickSpacing === 60) ?? configs[0];
  console.log(`AMM config: ${cfg.id}, tickSpacing=${cfg.tickSpacing}, fee=${cfg.tradeFeeRate / 1e4}%`);

  const { execute, extInfo } = await raydium.clmm.createPool({
    programId: CLMM_PROGRAM_ID,
    mint1: token(tokenA, "TKA") as any,
    mint2: token(tokenB, "TKB") as any,
    ammConfig: { ...cfg, id: new PublicKey(cfg.id), fundOwner: "", description: "" },
    initialPrice: price,
    txVersion,
  });
  const { txId } = await execute({ sendAndConfirm: true });
  const poolId = extInfo.address.id.toString();
  saveState({ pool: poolId, txs: { createPool: txId } });
  console.log("Пул создан:", addr(poolId));
  console.log(tx(txId));
});

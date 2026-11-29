/**
 * Неделя 12: vault обменивает токены через ваш CLMM-пул (CPI swap_v2).
 *   npm run w12:swap -- --amount 100            A → B, минимум = ожидаемое − 1%
 *   npm run w12:swap -- --amount 100 --back     B → A (вернуть второй токен в депозитный)
 *   npm run w12:swap -- --amount 100 --fail     минимум = ожидаемое + 5% → обмен отклонится (slippage)
 *   npm run w12:swap -- --all --back            обменять весь второй токен обратно
 */
import BN from "bn.js";
import {
  arg,
  clmmPoolKeys,
  connection,
  cu,
  flag,
  main,
  need,
  payer,
  program,
  quoteSwap,
  rem,
  saveState,
  tx,
  vaultPdas,
} from "./common";
import { CLMM_PROGRAM_ID } from "./common";
import { MEMO_PROGRAM_ID } from "@raydium-io/raydium-sdk-v2";
// (тот же порядок remaining_accounts, что и в Raydium SDK: bitmap extension, затем tick arrays)
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";

main(async () => {
  const tokenA = need("tokenA");
  const tokenB = need("tokenB");
  const p = vaultPdas(tokenA);
  const v = await program.account.vaultState.fetch(p.vaultState);

  const sellDeposit = !flag("back");
  const inputMint = sellDeposit ? tokenA : tokenB;
  const inputVault = sellDeposit ? p.depositVault : p.secondVault;
  const amountIn = flag("all")
    ? new BN((await connection.getTokenAccountBalance(inputVault)).value.amount)
    : new BN(Math.round(Number(arg("amount", "100")) * 1e6));
  if (amountIn.isZero()) throw new Error("Нечего обменивать");

  const q = await quoteSwap(v.pool, inputMint, amountIn);
  const fail = flag("fail");
  const minOut = fail ? q.expectedOut.muln(105).divn(100) : q.expectedOut.muln(99).divn(100);
  const priceBefore = q.keys.price;
  console.log(`Отдаём ${amountIn.toNumber() / 1e6}, ожидаем ${q.expectedOut.toNumber() / 1e6}, минимум ${minOut.toNumber() / 1e6}`);

  const [inputPoolVault, outputPoolVault] = inputMint.equals(q.keys.mint0)
    ? [q.keys.vault0, q.keys.vault1]
    : [q.keys.vault1, q.keys.vault0];

  const builder = program.methods
    .swap(amountIn, minOut, sellDeposit)
    .accountsPartial({
      admin: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint: tokenA,
      secondMint: tokenB,
      clmmProgram: CLMM_PROGRAM_ID,
      ammConfig: q.keys.ammConfig,
      pool: v.pool,
      inputPoolVault,
      outputPoolVault,
      observationState: q.keys.observation,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    })
    .remainingAccounts(q.remaining.map((k) => rem(k)))
    .preInstructions(cu());

  if (fail) {
    // Пропускаем preflight, чтобы упавшая транзакция попала в сеть и была видна в Explorer.
    const t = await builder.transaction();
    const sig = await connection.sendTransaction(t, [payer], { skipPreflight: true });
    saveState({ txs: { swapRejected: sig } });
    let err: unknown = null;
    try {
      const bh = await connection.getLatestBlockhash();
      err = (await connection.confirmTransaction({ signature: sig, ...bh }, "confirmed")).value.err;
    } catch (e) {
      err = e; // web3.js бросает исключение, если транзакция упала
    }
    console.log(err ? "Обмен отклонён (slippage), как и ожидалось:" : "Неожиданно прошёл:", tx(sig));
    if (err) console.log("Ошибка:", JSON.stringify(err));
    return;
  }

  const sig = await builder.rpc();
  saveState({ txs: { [sellDeposit ? "swapAtoB" : "swapBtoA"]: sig } });
  const after = await clmmPoolKeys(v.pool);
  console.log("Обмен выполнен:", tx(sig));
  const t0 = after.mint0.equals(tokenA) ? "A" : "B";
  const t1 = t0 === "A" ? "B" : "A";
  console.log(`Цена пула (${t1} за 1 ${t0}): было ${priceBefore.toFixed(6)}, стало ${after.price.toFixed(6)}`);
});

/** Неделя 12: подключить CLMM-пул к vault и создать второе хранилище. */
import { addr, main, need, payer, program, saveState, tx, vaultPdas } from "./common";

main(async () => {
  const tokenA = need("tokenA");
  const tokenB = need("tokenB");
  const pool = need("pool");
  const p = vaultPdas(tokenA);
  const v = await program.account.vaultState.fetch(p.vaultState);
  if (v.pool.equals(pool)) {
    console.log("Пул уже подключён. second_vault:", addr(v.secondVault));
    return;
  }
  const sig = await program.methods
    .setPool()
    .accountsPartial({
      admin: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      pool,
      depositMint: tokenA,
      secondMint: tokenB,
      secondVault: p.secondVault,
    })
    .rpc();
  saveState({ txs: { setPool: sig } });
  console.log("Пул подключён:", tx(sig));
  console.log("second_vault:", addr(p.secondVault));
});

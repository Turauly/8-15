/** Неделя 10: вывести. Пример: npm run w10:withdraw -- --shares 500 (без --shares — все share). */
import BN from "bn.js";
import {
  arg,
  ata,
  connection,
  main,
  need,
  payer,
  program,
  saveState,
  secondVaultOrNull,
  tx,
  userPda,
  vaultPdas,
} from "./common";

main(async () => {
  const depositMint = need("tokenA");
  const p = vaultPdas(depositMint);
  const v = await program.account.vaultState.fetch(p.vaultState);
  const userShare = ata(p.shareMint, payer.publicKey);
  const userToken = ata(depositMint, payer.publicKey);

  const sharesArg = arg("shares");
  const shares = sharesArg
    ? new BN(Math.round(Number(sharesArg) * 1e6))
    : new BN((await connection.getTokenAccountBalance(userShare)).value.amount);

  const before = BigInt((await connection.getTokenAccountBalance(userToken)).value.amount);
  const sig = await program.methods
    .withdraw(shares)
    .accountsPartial({
      user: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      userAccount: userPda(p.vaultState, payer.publicKey),
      depositVault: p.depositVault,
      shareMint: p.shareMint,
      userTokenAccount: userToken,
      userShareAccount: userShare,
      secondVault: secondVaultOrNull(v),
    })
    .rpc();
  saveState({ txs: { withdraw: sig } });
  const after = BigInt((await connection.getTokenAccountBalance(userToken)).value.amount);
  console.log(`Сожжено ${Number(shares.toString()) / 1e6} share, получено ${Number(after - before) / 1e6} токенов`);
  console.log(tx(sig));
  console.log("В Explorer откройте «Inner Instructions»: там Token Program: Burn и Token Program: Transfer (CPI).");
});

/** Неделя 9: внести токены. Пример: npm run w9:deposit -- --amount 1000 */
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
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
  const human = Number(arg("amount", "1000"));
  const amount = new BN(Math.round(human * 1e6));

  const userShare = ata(p.shareMint, payer.publicKey);
  const sig = await program.methods
    .deposit(amount)
    .accountsPartial({
      user: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      userAccount: userPda(p.vaultState, payer.publicKey),
      depositVault: p.depositVault,
      shareMint: p.shareMint,
      userTokenAccount: ata(depositMint, payer.publicKey),
      userShareAccount: userShare,
      secondVault: secondVaultOrNull(v),
    })
    .preInstructions([
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, userShare, payer.publicKey, p.shareMint),
    ])
    .rpc();
  saveState({ txs: { deposit: sig } });
  const bal = await connection.getTokenAccountBalance(userShare);
  console.log(`Внесено ${human}. Share на кошельке: ${bal.value.uiAmountString}`);
  console.log(tx(sig));
});

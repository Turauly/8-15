/** Неделя 8: создать депозитный токен (если нет), vault и карточку пользователя. */
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { addr, connection, loadState, main, payer, program, saveState, tx, userPda, vaultPdas } from "./common";

main(async () => {
  let s = loadState();
  if (!s.tokenA) {
    const mint = await createMint(connection, payer, payer.publicKey, null, 6);
    const acc = await getOrCreateAssociatedTokenAccount(connection, payer, mint, payer.publicKey);
    await mintTo(connection, payer, mint, acc.address, payer, 1_000_000n * 10n ** 6n);
    saveState({ tokenA: mint.toBase58() });
    console.log("Токен A (депозитный) создан:", mint.toBase58());
    s = loadState();
  }
  const depositMint = new PublicKey(s.tokenA!);
  const p = vaultPdas(depositMint);

  if (!(await connection.getAccountInfo(p.vaultState))) {
    const sig = await program.methods
      .initializeVault()
      .accountsPartial({ admin: payer.publicKey, depositMint, ...p })
      .rpc();
    saveState({ vaultState: p.vaultState.toBase58(), txs: { initVault: sig } });
    console.log("Vault создан:", tx(sig));
  }

  const ua = userPda(p.vaultState, payer.publicKey);
  if (!(await connection.getAccountInfo(ua))) {
    const sig = await program.methods
      .openUserAccount()
      .accountsPartial({ user: payer.publicKey, vaultState: p.vaultState, userAccount: ua })
      .rpc();
    saveState({ txs: { openUserAccount: sig } });
    console.log("Карточка пользователя создана:", tx(sig));
  }

  console.log("\nСхема аккаунтов (для README):");
  console.table({
    program: addr(program.programId),
    vaultState: addr(p.vaultState),
    authority_PDA: addr(p.authority),
    shareMint: addr(p.shareMint),
    depositVault: addr(p.depositVault),
    userAccount: addr(ua),
  });
});

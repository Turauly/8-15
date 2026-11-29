/** Неделя 13: собрать накопленные комиссии позиции vault. */
import { connection, cu, main, manageAccounts, need, program, saveState, tx } from "./common";

main(async () => {
  const m = await manageAccounts(need("tokenA"), need("tokenB"));
  const before = await balances(m.p.depositVault, m.p.secondVault);
  const sig = await program.methods
    .collectFees()
    .accountsPartial(m.accounts)
    .remainingAccounts(m.remaining)
    .preInstructions(cu())
    .rpc();
  const after = await balances(m.p.depositVault, m.p.secondVault);
  saveState({ txs: { collectFees: sig } });
  console.log(`Комиссии: +${(after[0] - before[0]) / 1e6} депозитного (A), +${(after[1] - before[1]) / 1e6} второго (B)`);
  console.log(tx(sig));
});

async function balances(...accs: import("@solana/web3.js").PublicKey[]) {
  return Promise.all(accs.map(async (a) => Number((await connection.getTokenAccountBalance(a)).value.amount)));
}

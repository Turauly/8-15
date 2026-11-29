/** Сводка по vault в devnet: балансы, share, цена share, позиция. */
import { PublicKey } from "@solana/web3.js";
import { addr, clmmPoolKeys, connection, loadState, main, need, program, readPosition, vaultPdas } from "./common";

const ui = async (a: PublicKey) => {
  try {
    return Number((await connection.getTokenAccountBalance(a)).value.amount) / 1e6;
  } catch {
    return 0;
  }
};

main(async () => {
  const p = vaultPdas(need("tokenA"));
  const v = await program.account.vaultState.fetch(p.vaultState);
  const share = await connection.getTokenSupply(p.shareMint);
  const shares = Number(share.value.amount) / 1e6;
  const a = await ui(p.depositVault);
  console.log("Vault:", addr(p.vaultState));
  console.log(`  admin:            ${v.admin.toBase58()}`);
  console.log(`  в хранилище A:    ${a}`);
  console.log(`  выпущено share:   ${shares}`);
  console.log(`  цена 1 share:     ${shares ? (a / shares).toFixed(6) : "—"} A`);
  console.log(`  total_deposited:  ${v.totalDeposited.toNumber() / 1e6}`);
  if (!v.pool.equals(PublicKey.default)) {
    const k = await clmmPoolKeys(v.pool);
    const [t0, t1] = k.mint0.equals(v.depositMint) ? ["A", "B"] : ["B", "A"];
    console.log(`  пул:              ${addr(v.pool)}  цена ${k.price.toFixed(6)} ${t1} за 1 ${t0}, тик ${k.tickCurrent}`);
    console.log(`  в хранилище B:    ${await ui(p.secondVault)}`);
  }
  if (!v.positionNftMint.equals(PublicKey.default)) {
    const pos = await readPosition(v.positionNftMint);
    console.log(`  позиция NFT:      ${addr(v.positionNftMint)}`);
    console.log(`  тики:             ${pos.tickLower} … ${pos.tickUpper}, liquidity ${pos.liquidity.toString()}`);
  }
  console.log("\nТранзакции:", loadState().txs);
});

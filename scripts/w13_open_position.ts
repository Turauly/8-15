/**
 * Неделя 13: vault открывает позицию в CLMM-пуле вокруг текущей цены.
 *   npm run w13:open -- --range 5     диапазон ±5% (правило из методички: ±5–10%)
 * Перед этим сделайте swap (w12:swap), чтобы у vault были оба токена.
 */
import { LiquidityMathUtil, TickUtil } from "@raydium-io/raydium-sdk-v2";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import BN from "bn.js";
import {
  CLMM_PROGRAM_ID,
  addr,
  arg,
  clmmPoolKeys,
  connection,
  cu,
  main,
  need,
  payer,
  positionAccounts,
  program,
  rangeTicks,
  rem,
  saveState,
  tx,
  vaultPdas,
} from "./common";

const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

main(async () => {
  const tokenA = need("tokenA");
  const tokenB = need("tokenB");
  const p = vaultPdas(tokenA);
  const v = await program.account.vaultState.fetch(p.vaultState);
  const keys = await clmmPoolKeys(v.pool);
  const rangePct = Number(arg("range", "5"));

  const r = rangeTicks(keys.price, rangePct, keys.decimals0, keys.decimals1, keys.tickSpacing);
  console.log(`Цена пула: ${keys.price.toFixed(6)}; диапазон ${r.priceLower.toFixed(6)} … ${r.priceUpper.toFixed(6)}`);
  console.log(`Тики: ${r.tickLower} … ${r.tickUpper} (текущий ${keys.tickCurrent})`);

  // Балансы vault в порядке token_0 / token_1 пула.
  const balDeposit = new BN((await connection.getTokenAccountBalance(p.depositVault)).value.amount);
  const balSecond = new BN((await connection.getTokenAccountBalance(p.secondVault)).value.amount);
  const depositIs0 = keys.mint0.equals(tokenA);
  const [max0, max1] = depositIs0 ? [balDeposit, balSecond] : [balSecond, balDeposit];

  // Ликвидность, которую можно обеспечить имеющимися токенами (99% — запас на округление).
  const liquidity = LiquidityMathUtil.getLiquidityFromAmounts(
    keys.sqrtPriceX64,
    TickUtil.getSqrtPriceAtTick(r.tickLower),
    TickUtil.getSqrtPriceAtTick(r.tickUpper),
    max0,
    max1,
  )
    .muln(99)
    .divn(100);
  if (liquidity.isZero()) throw new Error("У vault не хватает одного из токенов: сделайте w12:swap");
  const need_ = LiquidityMathUtil.getAmountsForLiquidity(
    keys.sqrtPriceX64,
    TickUtil.getSqrtPriceAtTick(r.tickLower),
    TickUtil.getSqrtPriceAtTick(r.tickUpper),
    liquidity,
    true,
  );
  console.log(`Ликвидность ${liquidity.toString()}, нужно ~${need_.amountA.toNumber() / 1e6} token0 и ~${need_.amountB.toNumber() / 1e6} token1`);

  const nft = Keypair.generate();
  const pa = positionAccounts(keys, nft.publicKey, p.authority, r.tickLower, r.tickUpper);

  const sig = await program.methods
    .openClmmPosition(
      r.tickLower,
      r.tickUpper,
      r.arrayLower,
      r.arrayUpper,
      liquidity,
      max0,
      max1,
      new BN(0.02 * LAMPORTS_PER_SOL), // SOL на rent аккаунтов позиции → PDA authority
    )
    .accountsPartial({
      admin: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      positionNftMint: nft.publicKey,
      positionNftAccount: pa.positionNftAccount,
      metadataAccount: pa.metadataAccount,
      pool: v.pool,
      protocolPosition: pa.protocolPosition,
      tickArrayLower: pa.tickArrayLower,
      tickArrayUpper: pa.tickArrayUpper,
      personalPosition: pa.personalPosition,
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint: tokenA,
      secondMint: tokenB,
      poolVault0: keys.vault0,
      poolVault1: keys.vault1,
      clmmProgram: CLMM_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      metadataProgram: METADATA_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    })
    .remainingAccounts([rem(keys.bitmapExt)])
    .preInstructions(cu(800_000))
    .signers([nft])
    .rpc();

  saveState({ vaultPositionNft: nft.publicKey.toBase58(), txs: { vaultOpenPosition: sig } });
  console.log("Позиция vault открыта. NFT:", addr(nft.publicKey));
  console.log(tx(sig));
});

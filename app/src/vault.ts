/**
 * Клиент vault для браузера: те же вызовы, что и в scripts/, но подписывает кошелёк (Phantom/Solflare).
 */
import { AnchorProvider, Program, type Wallet } from "@coral-xyz/anchor";
import {
  DEV_API_URLS,
  LiquidityMathUtil,
  MEMO_PROGRAM_ID,
  PersonalPositionLayout,
  PoolInfoLayout,
  Raydium,
  TickArrayBitmapExtensionLayout,
  TickArrayUtil,
  TickUtil,
  getPdaExBitmapAccount,
  getPdaMetadataKey,
  getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress,
  getPdaTickArrayAddress,
  swapInternal,
} from "@raydium-io/raydium-sdk-v2";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
} from "@solana/web3.js";
import BN from "bn.js";
import Decimal from "decimal.js";

import idl from "./generated/liquidity_vault.json";
import devnetState from "./generated/devnet-state.json";
import localnetState from "./generated/localnet-state.json";
import type { LiquidityVault } from "./generated/liquidity_vault";

export const CLMM_PROGRAM_ID = new PublicKey("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");
const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const IS_LOCAL = /localhost|127\.0\.0\.1/.test(import.meta.env.VITE_RPC_URL ?? "");
const state: any = IS_LOCAL ? localnetState : devnetState;
export const DEPOSIT_MINT = state.tokenA ? new PublicKey(state.tokenA) : PublicKey.default;
const DEC = 1e6;

const CLUSTER_Q = IS_LOCAL ? "cluster=custom&customUrl=http%3A%2F%2Flocalhost%3A8899" : "cluster=devnet";
export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?${CLUSTER_Q}`;
export const explorerAddr = (a: PublicKey | string) =>
  `https://explorer.solana.com/address/${a.toString()}?${CLUSTER_Q}`;

const cu = (units = 600_000) => [
  ComputeBudgetProgram.setComputeUnitLimit({ units }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
];
const rem = (pubkey: PublicKey) => ({ pubkey, isWritable: true, isSigner: false });
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

export function makeProgram(connection: Connection, wallet: Wallet) {
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  return new Program<LiquidityVault>(idl as any, provider);
}

export function pdas(programId: PublicKey, depositMint = DEPOSIT_MINT) {
  const f = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, programId)[0];
  const vaultState = f(Buffer.from("vault"), depositMint.toBuffer());
  return {
    vaultState,
    authority: f(Buffer.from("authority"), vaultState.toBuffer()),
    shareMint: f(Buffer.from("share_mint"), vaultState.toBuffer()),
    depositVault: f(Buffer.from("deposit_vault"), vaultState.toBuffer()),
    secondVault: f(Buffer.from("second_vault"), vaultState.toBuffer()),
    user: (u: PublicKey) => f(Buffer.from("user"), vaultState.toBuffer(), u.toBuffer()),
  };
}

async function uiBalance(c: Connection, a: PublicKey) {
  try {
    return Number((await c.getTokenAccountBalance(a)).value.amount) / DEC;
  } catch {
    return 0;
  }
}

// ─────────────── Raydium ───────────────
async function poolKeys(c: Connection, pool: PublicKey) {
  const info = await c.getAccountInfo(pool);
  if (!info) throw new Error("Пул не найден");
  const p = PoolInfoLayout.decode(info.data);
  return {
    pool,
    ammConfig: p.configId,
    mint0: p.mintA,
    vault0: p.vaultA,
    vault1: p.vaultB,
    observation: p.observationId,
    tickSpacing: p.tickSpacing,
    tickCurrent: p.tickCurrent,
    sqrtPriceX64: p.sqrtPriceX64,
    dec0: p.mintDecimalsA,
    dec1: p.mintDecimalsB,
    price: TickUtil.sqrtPriceX64ToPrice(p.sqrtPriceX64, p.mintDecimalsA, p.mintDecimalsB),
    bitmapExt: getPdaExBitmapAccount(CLMM_PROGRAM_ID, pool).publicKey,
    tickArray: (i: number) => getPdaTickArrayAddress(CLMM_PROGRAM_ID, pool, i).publicKey,
  };
}

let raydium: Raydium | undefined;
async function getRaydium(c: Connection, owner: PublicKey) {
  raydium ??= await Raydium.load({
    owner,
    connection: c,
    cluster: "devnet",
    disableFeatureCheck: true,
    disableLoadToken: true,
    urlConfigs: { ...DEV_API_URLS, BASE_HOST: "https://api-v3-devnet.raydium.io" },
  });
  return raydium;
}

// ─────────────── статус ───────────────
export type Status = Awaited<ReturnType<typeof fetchStatus>>;

export async function fetchStatus(program: Program<LiquidityVault>, user?: PublicKey) {
  const c = program.provider.connection;
  if (DEPOSIT_MINT.equals(PublicKey.default)) return null;
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetchNullable(p.vaultState);
  if (!v) return null;
  const supply = Number((await c.getTokenSupply(p.shareMint)).value.amount) / DEC;
  const inVaultA = await uiBalance(c, p.depositVault);
  const hasPool = !v.pool.equals(PublicKey.default);
  const hasPosition = !v.positionNftMint.equals(PublicKey.default);
  const pool = hasPool ? await poolKeys(c, v.pool) : null;
  let position: { tickLower: number; tickUpper: number; liquidity: string; inRange: boolean } | null = null;
  if (hasPosition && pool) {
    const info = await c.getAccountInfo(getPdaPersonalPositionAddress(CLMM_PROGRAM_ID, v.positionNftMint).publicKey);
    if (info) {
      const pos = PersonalPositionLayout.decode(info.data);
      position = {
        tickLower: pos.tickLower,
        tickUpper: pos.tickUpper,
        liquidity: pos.liquidity.toString(),
        inRange: pool.tickCurrent >= pos.tickLower && pool.tickCurrent < pos.tickUpper,
      };
    }
  }
  const userInfo = user
    ? {
        tokenA: await uiBalance(c, ata(DEPOSIT_MINT, user)),
        shares: await uiBalance(c, ata(p.shareMint, user)),
        card: await program.account.userAccount.fetchNullable(p.user(user)),
        sol: (await c.getBalance(user)) / LAMPORTS_PER_SOL,
      }
    : null;
  return {
    pdas: p,
    vault: v,
    isAdmin: !!user && v.admin.equals(user),
    supply,
    inVaultA,
    inVaultB: hasPool ? await uiBalance(c, p.secondVault) : 0,
    sharePrice: supply > 0 ? inVaultA / supply : 1,
    hasPool,
    hasPosition,
    // pool.price = token1 за 1 token0; приводим к «B за 1 A» независимо от порядка токенов в пуле
    poolPrice: pool ? (pool.mint0.equals(v.depositMint) ? pool.price.toNumber() : 1 / pool.price.toNumber()) : null,
    position,
    user: userInfo,
  };
}

// ─────────────── пользователь ───────────────
export async function deposit(program: Program<LiquidityVault>, user: PublicKey, amountUi: number) {
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetch(p.vaultState);
  const pre = [createAssociatedTokenAccountIdempotentInstruction(user, ata(p.shareMint, user), user, p.shareMint)];
  const card = await program.account.userAccount.fetchNullable(p.user(user));
  if (!card) {
    pre.push(
      await program.methods
        .openUserAccount()
        .accountsPartial({ user, vaultState: p.vaultState, userAccount: p.user(user) })
        .instruction(),
    );
  }
  return program.methods
    .deposit(new BN(Math.round(amountUi * DEC)))
    .accountsPartial({
      user,
      vaultState: p.vaultState,
      authority: p.authority,
      userAccount: p.user(user),
      depositVault: p.depositVault,
      shareMint: p.shareMint,
      userTokenAccount: ata(DEPOSIT_MINT, user),
      userShareAccount: ata(p.shareMint, user),
      secondVault: v.pool.equals(PublicKey.default) ? null : v.secondVault,
    })
    .preInstructions(pre)
    .rpc();
}

export async function withdraw(program: Program<LiquidityVault>, user: PublicKey, sharesUi: number) {
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetch(p.vaultState);
  return program.methods
    .withdraw(new BN(Math.round(sharesUi * DEC)))
    .accountsPartial({
      user,
      vaultState: p.vaultState,
      authority: p.authority,
      userAccount: p.user(user),
      depositVault: p.depositVault,
      shareMint: p.shareMint,
      userTokenAccount: ata(DEPOSIT_MINT, user),
      userShareAccount: ata(p.shareMint, user),
      secondVault: v.pool.equals(PublicKey.default) ? null : v.secondVault,
    })
    .rpc();
}

// ─────────────── администратор ───────────────
export async function adminSwap(
  program: Program<LiquidityVault>,
  admin: PublicKey,
  amountUi: number | "all",
  sellDeposit: boolean,
  slippagePct = 1,
) {
  const c = program.provider.connection;
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetch(p.vaultState);
  const keys = await poolKeys(c, v.pool);
  const inputMint = sellDeposit ? v.depositMint : v.secondMint;
  const amountIn =
    amountUi === "all"
      ? new BN((await c.getTokenAccountBalance(sellDeposit ? p.depositVault : p.secondVault)).value.amount)
      : new BN(Math.round(amountUi * DEC));
  if (amountIn.isZero()) throw new Error("Нечего обменивать");

  const zeroForOne = inputMint.equals(keys.mint0);
  const ray = await getRaydium(c, admin);
  const { rpcData, configInfo, tickArrays } = await ray.clmm.getSwapPoolInfo(v.pool, zeroForOne);
  const bitmap = await c.getAccountInfo(keys.bitmapExt);
  const sim = swapInternal({
    programId: CLMM_PROGRAM_ID,
    poolId: v.pool,
    poolInfo: rpcData,
    tickArrays,
    configInfo,
    tickarrayBitmapExtension: TickArrayBitmapExtensionLayout.decode(bitmap!.data),
    amountSpecified: amountIn,
    sqrtPriceLimitX64: new BN(0),
    zeroForOne,
    isBaseInput: true,
    blockTimestamp: Math.floor(Date.now() / 1000),
    includeExtraTickArrays: true,
  });
  const minOut = sim.amountCalculated.muln(Math.round(10_000 - slippagePct * 100)).divn(10_000);
  const [inPV, outPV] = zeroForOne ? [keys.vault0, keys.vault1] : [keys.vault1, keys.vault0];
  const ticks = sim.accounts.filter((a) => !a.equals(keys.bitmapExt));

  const sig = await program.methods
    .swap(amountIn, minOut, sellDeposit)
    .accountsPartial({
      admin,
      vaultState: p.vaultState,
      authority: p.authority,
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint: v.depositMint,
      secondMint: v.secondMint,
      clmmProgram: CLMM_PROGRAM_ID,
      ammConfig: keys.ammConfig,
      pool: v.pool,
      inputPoolVault: inPV,
      outputPoolVault: outPV,
      observationState: keys.observation,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    })
    .remainingAccounts([keys.bitmapExt, ...ticks].map(rem))
    .preInstructions(cu())
    .rpc();
  return { sig, expectedOut: sim.amountCalculated.toNumber() / DEC, minOut: minOut.toNumber() / DEC };
}

export async function adminOpenPosition(program: Program<LiquidityVault>, admin: PublicKey, rangePct: number) {
  const c = program.provider.connection;
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetch(p.vaultState);
  const k = await poolKeys(c, v.pool);
  const tick = (x: Decimal) => TickUtil.toTickIndex(TickUtil.priceToTick(x, k.dec0, k.dec1), k.tickSpacing);
  let lo = tick(k.price.mul(1 - rangePct / 100));
  let hi = tick(k.price.mul(1 + rangePct / 100));
  if (lo > hi) [lo, hi] = [hi, lo];
  if (lo === hi) hi += k.tickSpacing;

  const balD = new BN((await c.getTokenAccountBalance(p.depositVault)).value.amount);
  const balS = new BN((await c.getTokenAccountBalance(p.secondVault)).value.amount);
  const [max0, max1] = k.mint0.equals(v.depositMint) ? [balD, balS] : [balS, balD];
  const liquidity = LiquidityMathUtil.getLiquidityFromAmounts(
    k.sqrtPriceX64,
    TickUtil.getSqrtPriceAtTick(lo),
    TickUtil.getSqrtPriceAtTick(hi),
    max0,
    max1,
  )
    .muln(99)
    .divn(100);
  if (liquidity.isZero()) throw new Error("Нужны оба токена: сначала сделайте обмен");

  const nft = Keypair.generate();
  return program.methods
    .openClmmPosition(
      lo,
      hi,
      TickArrayUtil.getTickArrayStartIndex(lo, k.tickSpacing),
      TickArrayUtil.getTickArrayStartIndex(hi, k.tickSpacing),
      liquidity,
      max0,
      max1,
      new BN(0.02 * LAMPORTS_PER_SOL),
    )
    .accountsPartial({
      admin,
      vaultState: p.vaultState,
      authority: p.authority,
      positionNftMint: nft.publicKey,
      positionNftAccount: ata(nft.publicKey, p.authority),
      metadataAccount: getPdaMetadataKey(nft.publicKey).publicKey,
      pool: v.pool,
      protocolPosition: getPdaProtocolPositionAddress(CLMM_PROGRAM_ID, v.pool, lo, hi).publicKey,
      tickArrayLower: k.tickArray(TickArrayUtil.getTickArrayStartIndex(lo, k.tickSpacing)),
      tickArrayUpper: k.tickArray(TickArrayUtil.getTickArrayStartIndex(hi, k.tickSpacing)),
      personalPosition: getPdaPersonalPositionAddress(CLMM_PROGRAM_ID, nft.publicKey).publicKey,
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint: v.depositMint,
      secondMint: v.secondMint,
      poolVault0: k.vault0,
      poolVault1: k.vault1,
      clmmProgram: CLMM_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      metadataProgram: METADATA_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
    })
    .remainingAccounts([rem(k.bitmapExt)])
    .preInstructions(cu(800_000))
    .signers([nft])
    .rpc();
}

async function manage(program: Program<LiquidityVault>, admin: PublicKey) {
  const c = program.provider.connection;
  const p = pdas(program.programId);
  const v = await program.account.vaultState.fetch(p.vaultState);
  if (v.positionNftMint.equals(PublicKey.default)) throw new Error("Позиция не открыта");
  const k = await poolKeys(c, v.pool);
  const personal = getPdaPersonalPositionAddress(CLMM_PROGRAM_ID, v.positionNftMint).publicKey;
  const pos = PersonalPositionLayout.decode((await c.getAccountInfo(personal))!.data);
  return {
    k,
    pos,
    accounts: {
      admin,
      vaultState: p.vaultState,
      authority: p.authority,
      positionNftMint: v.positionNftMint,
      positionNftAccount: ata(v.positionNftMint, p.authority),
      personalPosition: personal,
      pool: v.pool,
      protocolPosition: getPdaProtocolPositionAddress(CLMM_PROGRAM_ID, v.pool, pos.tickLower, pos.tickUpper).publicKey,
      tickArrayLower: k.tickArray(TickArrayUtil.getTickArrayStartIndex(pos.tickLower, k.tickSpacing)),
      tickArrayUpper: k.tickArray(TickArrayUtil.getTickArrayStartIndex(pos.tickUpper, k.tickSpacing)),
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint: v.depositMint,
      secondMint: v.secondMint,
      poolVault0: k.vault0,
      poolVault1: k.vault1,
      clmmProgram: CLMM_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    },
  };
}

export async function adminCollectFees(program: Program<LiquidityVault>, admin: PublicKey) {
  const m = await manage(program, admin);
  return program.methods
    .collectFees()
    .accountsPartial(m.accounts)
    .remainingAccounts([rem(m.k.bitmapExt)])
    .preInstructions(cu())
    .rpc();
}

export async function adminClosePosition(program: Program<LiquidityVault>, admin: PublicKey, slippagePct = 1) {
  const m = await manage(program, admin);
  const exp = LiquidityMathUtil.getAmountsForLiquidity(
    m.k.sqrtPriceX64,
    TickUtil.getSqrtPriceAtTick(m.pos.tickLower),
    TickUtil.getSqrtPriceAtTick(m.pos.tickUpper),
    m.pos.liquidity,
    false,
  );
  const f = Math.round(10_000 - slippagePct * 100);
  return program.methods
    .closeClmmPosition(exp.amountA.muln(f).divn(10_000), exp.amountB.muln(f).divn(10_000))
    .accountsPartial(m.accounts)
    .remainingAccounts([rem(m.k.bitmapExt)])
    .preInstructions(cu())
    .rpc();
}

/**
 * Общие помощники для devnet-скриптов (недели 8–13).
 * Кошелёк: ANCHOR_WALLET или ~/.config/solana/id.json (НЕ коммитить!).
 * RPC: RPC_URL или https://api.devnet.solana.com
 */
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  clusterApiUrl,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  DEV_API_URLS,
  PoolInfoLayout,
  Raydium,
  TickArrayUtil,
  TickUtil,
  MEMO_PROGRAM_ID,
  PersonalPositionLayout,
  TickArrayBitmapExtensionLayout,
  TxVersion,
  getPdaExBitmapAccount,
  getPdaMetadataKey,
  getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress,
  getPdaTickArrayAddress,
  swapInternal,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import Decimal from "decimal.js";
import fs from "fs";
import os from "os";
import path from "path";

import idl from "../target/idl/liquidity_vault.json";
import type { LiquidityVault } from "../target/types/liquidity_vault";

export const RPC_URL = process.env.RPC_URL || clusterApiUrl("devnet");
export const connection = new Connection(RPC_URL, "confirmed");

const walletPath =
  process.env.ANCHOR_WALLET || path.join(os.homedir(), ".config", "solana", "id.json");
export const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))),
);

export const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(payer), {
  commitment: "confirmed",
});
anchor.setProvider(provider);
export const program = new Program<LiquidityVault>(idl as any, provider);

/** Raydium CLMM в devnet (совпадает с raydium-clmm-cpi feature "devnet"). */
export const CLMM_PROGRAM_ID = new PublicKey("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");

// ───────── состояние devnet (только публичные адреса, ключей тут нет) ─────────
// localnet (валидатор с клоном Raydium из devnet) пишет в отдельный файл.
export const IS_LOCAL = /localhost|127\.0\.0\.1/.test(RPC_URL);
const STATE_FILE = path.join(__dirname, IS_LOCAL ? "localnet-state.json" : "devnet-state.json");
export type DevnetState = Partial<{
  programId: string;
  tokenA: string; // депозитный токен vault
  tokenB: string; // второй токен пула
  vaultState: string;
  pool: string;
  manualPositionNft: string;
  vaultPositionNft: string;
  txs: Record<string, string>;
}>;
export function loadState(): DevnetState {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : {};
}
export function saveState(patch: DevnetState) {
  const s = { ...loadState(), ...patch, programId: program.programId.toBase58() };
  if (patch.txs) s.txs = { ...(loadState().txs || {}), ...patch.txs };
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}
export function need<K extends keyof DevnetState>(k: K): PublicKey {
  const v = loadState()[k];
  if (!v || typeof v !== "string") throw new Error(`В ${path.basename(STATE_FILE)} нет "${k}". Запустите предыдущий шаг.`);
  return new PublicKey(v);
}

// ───────── PDA vault ─────────
export function vaultPdas(depositMint: PublicKey) {
  const pid = program.programId;
  const [vaultState] = PublicKey.findProgramAddressSync([Buffer.from("vault"), depositMint.toBuffer()], pid);
  const [authority] = PublicKey.findProgramAddressSync([Buffer.from("authority"), vaultState.toBuffer()], pid);
  const [shareMint] = PublicKey.findProgramAddressSync([Buffer.from("share_mint"), vaultState.toBuffer()], pid);
  const [depositVault] = PublicKey.findProgramAddressSync([Buffer.from("deposit_vault"), vaultState.toBuffer()], pid);
  const [secondVault] = PublicKey.findProgramAddressSync([Buffer.from("second_vault"), vaultState.toBuffer()], pid);
  return { vaultState, authority, shareMint, depositVault, secondVault };
}
export function userPda(vaultState: PublicKey, user: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user"), vaultState.toBuffer(), user.toBuffer()],
    program.programId,
  )[0];
}
/** second_vault передаётся только если к vault уже подключён пул. */
export const secondVaultOrNull = (v: { pool: PublicKey; secondVault: PublicKey }) =>
  v.pool.equals(PublicKey.default) ? null : v.secondVault;

export const ata = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true);

export const cu = (units = 600_000) => [
  ComputeBudgetProgram.setComputeUnitLimit({ units }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
];

const CLUSTER_Q = IS_LOCAL ? "cluster=custom&customUrl=http%3A%2F%2Flocalhost%3A8899" : "cluster=devnet";
export const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?${CLUSTER_Q}`;
export const addr = (a: PublicKey | string) => `https://explorer.solana.com/address/${a.toString()}?${CLUSTER_Q}`;

export function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

// ───────── Raydium SDK (devnet) ─────────
let raydium: Raydium | undefined;
export async function initRaydium(loadToken = false): Promise<Raydium> {
  if (raydium) return raydium;
  raydium = await raydiumFor(payer, loadToken);
  return raydium;
}
export function raydiumFor(owner: Keypair, loadToken = false): Promise<Raydium> {
  return Raydium.load({
    owner,
    connection,
    cluster: "devnet",
    disableFeatureCheck: true,
    disableLoadToken: !loadToken,
    blockhashCommitment: "finalized",
    urlConfigs: {
      ...DEV_API_URLS,
      BASE_HOST: "https://api-v3-devnet.raydium.io",
      OWNER_BASE_HOST: "https://owner-v1-devnet.raydium.io",
      SWAP_HOST: "https://transaction-v1-devnet.raydium.io",
      CPMM_LOCK: "https://dynamic-ipfs-devnet.raydium.io/lock/cpmm/position",
    },
  });
}
export const txVersion = TxVersion.V0;

/** Диапазон ±pct% вокруг цены → тики, выровненные по tickSpacing. Цена = token1 за 1 token0 пула. */
export function rangeTicks(price: Decimal, pct: number, decA: number, decB: number, spacing: number) {
  const tick = (p: Decimal) => TickUtil.toTickIndex(TickUtil.priceToTick(p, decA, decB), spacing);
  let tickLower = tick(price.mul(1 - pct / 100));
  let tickUpper = tick(price.mul(1 + pct / 100));
  if (tickLower > tickUpper) [tickLower, tickUpper] = [tickUpper, tickLower];
  if (tickLower === tickUpper) tickUpper += spacing;
  return {
    tickLower,
    tickUpper,
    priceLower: TickUtil.tickToPrice(tickLower, decA, decB),
    priceUpper: TickUtil.tickToPrice(tickUpper, decA, decB),
    arrayLower: TickArrayUtil.getTickArrayStartIndex(tickLower, spacing),
    arrayUpper: TickArrayUtil.getTickArrayStartIndex(tickUpper, spacing),
  };
}

/** Ключи CLMM-пула, нужные инструкциям vault. */
export async function clmmPoolKeys(pool: PublicKey) {
  const info = await connection.getAccountInfo(pool);
  if (!info) throw new Error("Пул не найден: " + pool.toBase58());
  const p = PoolInfoLayout.decode(info.data);
  const bitmapExt = getPdaExBitmapAccount(CLMM_PROGRAM_ID, pool).publicKey;
  return {
    pool,
    ammConfig: p.configId,
    mint0: p.mintA,
    mint1: p.mintB,
    vault0: p.vaultA,
    vault1: p.vaultB,
    observation: p.observationId,
    tickSpacing: p.tickSpacing,
    tickCurrent: p.tickCurrent,
    decimals0: p.mintDecimalsA,
    decimals1: p.mintDecimalsB,
    sqrtPriceX64: p.sqrtPriceX64,
    price: TickUtil.sqrtPriceX64ToPrice(p.sqrtPriceX64, p.mintDecimalsA, p.mintDecimalsB),
    bitmapExt,
    tickArray: (startIndex: number) => getPdaTickArrayAddress(CLMM_PROGRAM_ID, pool, startIndex).publicKey,
  };
}

/**
 * Рассчитать ожидаемый результат обмена (симуляция Raydium SDK) и список
 * remaining_accounts для swap_v2: [tick_array_bitmap_extension, ...tick_arrays].
 */
export async function quoteSwap(pool: PublicKey, inputMint: PublicKey, amountIn: BN) {
  const raydium = await initRaydium();
  const keys = await clmmPoolKeys(pool);
  const zeroForOne = inputMint.equals(keys.mint0);
  const { rpcData, configInfo, tickArrays } = await raydium.clmm.getSwapPoolInfo(pool, zeroForOne);
  const bitmapInfo = await connection.getAccountInfo(keys.bitmapExt);
  const sim = swapInternal({
    programId: CLMM_PROGRAM_ID,
    poolId: pool,
    poolInfo: rpcData,
    tickArrays,
    configInfo,
    tickarrayBitmapExtension: TickArrayBitmapExtensionLayout.decode(bitmapInfo!.data),
    amountSpecified: amountIn,
    sqrtPriceLimitX64: new BN(0),
    zeroForOne,
    isBaseInput: true,
    blockTimestamp: Math.floor(Date.now() / 1000),
    includeExtraTickArrays: true,
  });
  const tickArrayAccounts = sim.accounts.filter((a) => !a.equals(keys.bitmapExt));
  return {
    keys,
    zeroForOne,
    expectedOut: sim.amountCalculated,
    remaining: [keys.bitmapExt, ...tickArrayAccounts],
  };
}

/** Аккаунты CLMM-позиции vault (NFT принадлежит PDA authority). */
export function positionAccounts(
  keys: Awaited<ReturnType<typeof clmmPoolKeys>>,
  nftMint: PublicKey,
  authority: PublicKey,
  tickLower: number,
  tickUpper: number,
) {
  return {
    positionNftAccount: getAssociatedTokenAddressSync(nftMint, authority, true),
    personalPosition: getPdaPersonalPositionAddress(CLMM_PROGRAM_ID, nftMint).publicKey,
    metadataAccount: getPdaMetadataKey(nftMint).publicKey,
    protocolPosition: getPdaProtocolPositionAddress(CLMM_PROGRAM_ID, keys.pool, tickLower, tickUpper).publicKey,
    tickArrayLower: keys.tickArray(TickArrayUtil.getTickArrayStartIndex(tickLower, keys.tickSpacing)),
    tickArrayUpper: keys.tickArray(TickArrayUtil.getTickArrayStartIndex(tickUpper, keys.tickSpacing)),
  };
}

/** Прочитать позицию Raydium (liquidity, тики, накопленные комиссии). */
export async function readPosition(nftMint: PublicKey) {
  const addrPos = getPdaPersonalPositionAddress(CLMM_PROGRAM_ID, nftMint).publicKey;
  const info = await connection.getAccountInfo(addrPos);
  if (!info) throw new Error("Позиция не найдена");
  return PersonalPositionLayout.decode(info.data);
}

/** Общие аккаунты для collect_fees / close_clmm_position. */
export async function manageAccounts(depositMint: PublicKey, secondMint: PublicKey) {
  const p = vaultPdas(depositMint);
  const v = await program.account.vaultState.fetch(p.vaultState);
  if (v.positionNftMint.equals(PublicKey.default)) throw new Error("У vault нет открытой позиции");
  const keys = await clmmPoolKeys(v.pool);
  const pos = await readPosition(v.positionNftMint);
  const pa = positionAccounts(keys, v.positionNftMint, p.authority, pos.tickLower, pos.tickUpper);
  return {
    p,
    v,
    keys,
    pos,
    accounts: {
      admin: payer.publicKey,
      vaultState: p.vaultState,
      authority: p.authority,
      positionNftMint: v.positionNftMint,
      positionNftAccount: pa.positionNftAccount,
      personalPosition: pa.personalPosition,
      pool: v.pool,
      protocolPosition: pa.protocolPosition,
      tickArrayLower: pa.tickArrayLower,
      tickArrayUpper: pa.tickArrayUpper,
      depositVault: p.depositVault,
      secondVault: p.secondVault,
      depositMint,
      secondMint,
      poolVault0: keys.vault0,
      poolVault1: keys.vault1,
      clmmProgram: CLMM_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenProgram2022: TOKEN_2022_PROGRAM_ID,
      memoProgram: MEMO_PROGRAM_ID,
    },
    remaining: [rem(keys.bitmapExt)],
  };
}

/** Аккаунт как remaining_account для CPI в Raydium. */
export const rem = (pubkey: PublicKey, isWritable = true) => ({ pubkey, isWritable, isSigner: false });

export function main(fn: () => Promise<void>) {
  fn()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      if (e?.logs) console.error(e.logs.join("\n"));
      process.exit(1);
    });
}

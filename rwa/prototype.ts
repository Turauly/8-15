/**
 * RWA / Stablecoin (силлабус, неделя 13) — прототип tKZT на Token-2022 в devnet.
 * Дизайн продукта — в rwa/README.md.
 *
 * Сценарий: эмитент выпускает тенге-стейблкоин с расширениями Token-2022 →
 * KYC (разморозка счёта) → выпуск под резерв → перевод с комиссией → перевод на счёт без KYC
 * отклонён → эмитент собирает комиссии → получатель погашает (burn) токены в фиат.
 *
 * Запуск: npx ts-node rwa/prototype.ts   (RPC_URL / ANCHOR_WALLET — как в scripts/)
 */
import {
  AccountState,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  burn,
  createAssociatedTokenAccountIdempotent,
  createInitializeDefaultAccountStateInstruction,
  createInitializeMetadataPointerInstruction,
  createInitializeMintInstruction,
  createInitializePermanentDelegateInstruction,
  createInitializeTransferFeeConfigInstruction,
  createTransferCheckedWithFeeInstruction,
  getAccount,
  getMintLen,
  getTransferFeeAmount,
  mintTo,
  thawAccount,
  tokenMetadataInitializeWithRentTransfer,
  transferCheckedWithFee,
  withdrawWithheldTokensFromAccounts,
} from "@solana/spl-token";
import { Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import fs from "fs";
import path from "path";
import { addr, connection, payer, tx } from "../scripts/common";

const DECIMALS = 2; // тиыны: 1 tKZT = 100 единиц
const U = 10 ** DECIMALS;
const FEE_BPS = 10; // 0.10% комиссия сети платежей
const MAX_FEE = BigInt(500 * U); // но не больше 500 tKZT за перевод
const P = TOKEN_2022_PROGRAM_ID;
const OUT = path.join(__dirname, "devnet-rwa.json");
const log: Record<string, string> = {};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Шаг сценария; бесплатный devnet RPC ограничивает частоту запросов — делаем паузу и повторяем. */
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  let r: T;
  for (let attempt = 1; ; attempt++) {
    await sleep(1500);
    try {
      r = await fn();
      break;
    } catch (e: any) {
      if (attempt >= 4 || !/429|Too Many|fetch failed|ECONNRESET/i.test(String(e?.message ?? e))) throw e;
      console.log(`  ${name}: RPC занят, повтор ${attempt}…`);
      await sleep(5000 * attempt);
    }
  }
  if (typeof r === "string") {
    log[name] = r;
    console.log(`✓ ${name}: ${tx(r)}`);
  }
  return r;
}

async function main() {
  const issuer = payer; // эмитент = mint / freeze / fee / permanent-delegate authority
  const sender = Keypair.generate(); // трудовой мигрант в КЗ
  const receiver = Keypair.generate(); // семья / мерчант
  const outsider = Keypair.generate(); // счёт без KYC
  const mint = Keypair.generate();

  // 1. Mint с расширениями Token-2022
  const exts = [
    ExtensionType.TransferFeeConfig,
    ExtensionType.DefaultAccountState,
    ExtensionType.PermanentDelegate,
    ExtensionType.MetadataPointer,
  ];
  const mintLen = getMintLen(exts);
  const rent = await connection.getMinimumBalanceForRentExemption(mintLen);
  await step("createMint", () =>
    sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: issuer.publicKey,
          newAccountPubkey: mint.publicKey,
          space: mintLen,
          lamports: rent,
          programId: P,
        }),
        createInitializeTransferFeeConfigInstruction(mint.publicKey, issuer.publicKey, issuer.publicKey, FEE_BPS, MAX_FEE, P),
        createInitializeDefaultAccountStateInstruction(mint.publicKey, AccountState.Frozen, P),
        createInitializePermanentDelegateInstruction(mint.publicKey, issuer.publicKey, P),
        createInitializeMetadataPointerInstruction(mint.publicKey, issuer.publicKey, mint.publicKey, P),
        createInitializeMintInstruction(mint.publicKey, DECIMALS, issuer.publicKey, issuer.publicKey, P),
      ),
      [issuer, mint],
    ),
  );
  await step("metadata", () =>
    tokenMetadataInitializeWithRentTransfer(
      connection, issuer, mint.publicKey, issuer.publicKey, issuer,
      "Tenge Stablecoin (test)", "tKZT", "", undefined, undefined, P,
    ),
  );

  // 2. Счета: по умолчанию ЗАМОРОЖЕНЫ (DefaultAccountState = Frozen)
  const ata = async (owner: Keypair) =>
    createAssociatedTokenAccountIdempotent(connection, issuer, mint.publicKey, owner.publicKey, undefined, P);
  const [aIssuer, aSender, aReceiver, aOutsider] = [await ata(issuer), await ata(sender), await ata(receiver), await ata(outsider)];

  // 3. KYC пройден → эмитент размораживает счета. outsider KYC не прошёл.
  for (const [name, a] of [["kycIssuer", aIssuer], ["kycSender", aSender], ["kycReceiver", aReceiver]] as const) {
    await step(name, () => thawAccount(connection, issuer, a, mint.publicKey, issuer, [], undefined, P));
  }

  // 4. Выпуск под резерв: отправитель внёс 100 000 ₸ в банк-партнёр → получает 100 000 tKZT
  await step("mintReserve", () => mintTo(connection, issuer, mint.publicKey, aSender, issuer, 100_000 * U, [], undefined, P));

  // 5. Перевод 25 000 tKZT с комиссией 0.10% (комиссия удерживается на счёте получателя)
  const amount = BigInt(25_000 * U);
  const fee = (amount * BigInt(FEE_BPS)) / 10_000n;
  await step("payment", () =>
    transferCheckedWithFee(connection, issuer, aSender, mint.publicKey, aReceiver, sender, amount, DECIMALS, fee < MAX_FEE ? fee : MAX_FEE, [], undefined, P),
  );

  // 6. Перевод на счёт без KYC → отклонён (счёт заморожен). Отправляем без preflight, чтобы
  //    отклонённая транзакция была видна в Explorer.
  const badSig = await step("sendRejected", async () => {
    const bad = new Transaction().add(
      createTransferCheckedWithFeeInstruction(aSender, mint.publicKey, aOutsider, sender.publicKey, BigInt(1_000 * U), DECIMALS, BigInt(1 * U), [], P),
    );
    bad.feePayer = issuer.publicKey;
    bad.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    bad.sign(issuer, sender);
    return connection.sendRawTransaction(bad.serialize(), { skipPreflight: true });
  });
  delete log.sendRejected;
  await sleep(4000);
  await connection.confirmTransaction(badSig, "confirmed").catch(() => null);
  const badStatus = await step("status", () => connection.getSignatureStatus(badSig, { searchTransactionHistory: true }));
  log.rejectedNoKyc = badSig;
  console.log(`✓ перевод на счёт без KYC ${badStatus.value?.err ? "ОТКЛОНЁН" : "прошёл (?)"}: ${tx(badSig)}`);

  // 7. Эмитент собирает удержанные комиссии
  const withheld =
    getTransferFeeAmount(await step("readFee", () => getAccount(connection, aReceiver, undefined, P)))?.withheldAmount ?? 0n;
  await step("collectFees", () =>
    withdrawWithheldTokensFromAccounts(connection, issuer, mint.publicKey, aIssuer, issuer, [], [aReceiver], undefined, P),
  );

  // 8. Погашение: получатель выводит 10 000 tKZT в фиат → токены сжигаются
  await step("redeem", () => burn(connection, issuer, aReceiver, mint.publicKey, receiver, 10_000 * U, [], undefined, P));

  const bal = async (a: typeof aSender) => Number((await getAccount(connection, a, undefined, P)).amount) / U;
  const supply = Number((await connection.getTokenSupply(mint.publicKey)).value.amount) / U;
  const summary = {
    mint: mint.publicKey.toBase58(),
    issuer: issuer.publicKey.toBase58(),
    balances: { sender: await bal(aSender), receiver: await bal(aReceiver), issuerFees: await bal(aIssuer), outsider: await bal(aOutsider) },
    withheldFeeCollected: Number(withheld) / U,
    supply,
    txs: log,
  };
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log("\nMint tKZT:", addr(mint.publicKey));
  console.log(summary.balances, "supply:", supply, "комиссия собрана:", summary.withheldFeeCollected);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});

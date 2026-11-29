/**
 * Тесты недель 8–10 на localnet: каркас, депозит/share, вывод, безопасность.
 * Запуск: anchor test
 */
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  mintTo,
  transfer,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { expect } from "chai";
import type { LiquidityVault } from "../target/types/liquidity_vault";

describe("liquidity-vault (недели 8–10)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.liquidityVault as Program<LiquidityVault>;
  const conn = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const alice = Keypair.generate();
  const bob = Keypair.generate();
  let mint: PublicKey;
  const pda = (...seeds: (Buffer | Uint8Array)[]) =>
    PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  let vaultState: PublicKey, authority: PublicKey, shareMint: PublicKey, depositVault: PublicKey;

  const bal = async (a: PublicKey) => Number((await getAccount(conn, a)).amount);
  const ata = (m: PublicKey, o: PublicKey) => getAssociatedTokenAddressSync(m, o);
  const userPda = (u: PublicKey) => pda(Buffer.from("user"), vaultState.toBuffer(), u.toBuffer());

  async function deposit(user: Keypair, amount: number) {
    return program.methods
      .deposit(new BN(amount))
      .accountsPartial({
        user: user.publicKey,
        vaultState,
        authority,
        userAccount: userPda(user.publicKey),
        depositVault,
        shareMint,
        userTokenAccount: ata(mint, user.publicKey),
        userShareAccount: ata(shareMint, user.publicKey),
        secondVault: null,
      })
      .signers([user])
      .rpc();
  }
  async function withdraw(user: Keypair, shares: number) {
    return program.methods
      .withdraw(new BN(shares))
      .accountsPartial({
        user: user.publicKey,
        vaultState,
        authority,
        userAccount: userPda(user.publicKey),
        depositVault,
        shareMint,
        userTokenAccount: ata(mint, user.publicKey),
        userShareAccount: ata(shareMint, user.publicKey),
        secondVault: null,
      })
      .signers([user])
      .rpc();
  }

  before(async () => {
    for (const u of [alice, bob]) {
      const sig = await conn.requestAirdrop(u.publicKey, 2 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig);
    }
    mint = await createMint(conn, admin, admin.publicKey, null, 6);
    for (const u of [alice, bob]) {
      const a = await createAssociatedTokenAccount(conn, admin, mint, u.publicKey);
      await mintTo(conn, admin, mint, a, admin, 10_000);
    }
    vaultState = pda(Buffer.from("vault"), mint.toBuffer());
    authority = pda(Buffer.from("authority"), vaultState.toBuffer());
    shareMint = pda(Buffer.from("share_mint"), vaultState.toBuffer());
    depositVault = pda(Buffer.from("deposit_vault"), vaultState.toBuffer());
  });

  it("неделя 8: создаёт vault (настройки, share-токен, хранилище)", async () => {
    await program.methods
      .initializeVault()
      .accountsPartial({ admin: admin.publicKey, depositMint: mint, vaultState, authority, shareMint, depositVault })
      .rpc();
    const v = await program.account.vaultState.fetch(vaultState);
    expect(v.admin.toBase58()).to.eq(admin.publicKey.toBase58());
    expect(v.shareMint.toBase58()).to.eq(shareMint.toBase58());
    // share-токен выпускает только PDA программы
    const { getMint } = await import("@solana/spl-token");
    const sm = await getMint(conn, shareMint);
    expect(sm.mintAuthority!.toBase58()).to.eq(authority.toBase58());
    // хранилищем владеет PDA, а не admin
    expect((await getAccount(conn, depositVault)).owner.toBase58()).to.eq(authority.toBase58());
  });

  it("неделя 8: пользователи открывают свои карточки (PDA от адреса)", async () => {
    for (const u of [alice, bob]) {
      await program.methods
        .openUserAccount()
        .accountsPartial({ user: u.publicKey, vaultState, userAccount: userPda(u.publicKey) })
        .signers([u])
        .rpc();
      await createAssociatedTokenAccount(conn, admin, shareMint, u.publicKey);
    }
    const card = await program.account.userAccount.fetch(userPda(alice.publicKey));
    expect(card.owner.toBase58()).to.eq(alice.publicKey.toBase58());
  });

  it("неделя 9: первый вкладчик получает share 1:1", async () => {
    await deposit(alice, 1_000);
    expect(await bal(ata(shareMint, alice.publicKey))).to.eq(1_000);
    expect(await bal(depositVault)).to.eq(1_000);
  });

  it("неделя 9: пример из методички — после дохода share стоят дороже (110 → 100 share)", async () => {
    // «Vault поработал и заработал»: +100 токенов в хранилище без выпуска share.
    await transfer(conn, admin, ata(mint, alice.publicKey), depositVault, alice, 100);
    await deposit(bob, 110);
    expect(await bal(ata(shareMint, bob.publicKey))).to.eq(100);
    const v = await program.account.vaultState.fetch(vaultState);
    expect(v.totalDeposited.toNumber()).to.eq(1_110);
    const card = await program.account.userAccount.fetch(userPda(bob.publicKey));
    expect(card.deposited.toNumber()).to.eq(110);
  });

  it("неделя 9: нельзя внести ноль", async () => {
    try {
      await deposit(alice, 0);
      expect.fail("должно упасть");
    } catch (e: any) {
      expect(e.error?.errorCode?.code).to.eq("ZeroAmount");
    }
  });

  it("неделя 10: вывод — сжигает share и возвращает долю", async () => {
    const before = await bal(ata(mint, bob.publicKey));
    await withdraw(bob, 100);
    // 100 share × 1210 токенов / 1100 share = 110
    expect((await bal(ata(mint, bob.publicKey))) - before).to.eq(110);
    expect(await bal(ata(shareMint, bob.publicKey))).to.eq(0);
  });

  it("неделя 10: нельзя вывести больше своих share", async () => {
    try {
      await withdraw(bob, 1);
      expect.fail("должно упасть");
    } catch (e: any) {
      expect(String(e)).to.match(/insufficient funds|0x1/i);
    }
  });

  it("безопасность: чужой не может выводить через карточку Alice", async () => {
    try {
      await program.methods
        .withdraw(new BN(10))
        .accountsPartial({
          user: bob.publicKey,
          vaultState,
          authority,
          userAccount: userPda(alice.publicKey),
          depositVault,
          shareMint,
          userTokenAccount: ata(mint, bob.publicKey),
          userShareAccount: ata(shareMint, alice.publicKey),
          secondVault: null,
        })
        .signers([bob])
        .rpc();
      expect.fail("должно упасть");
    } catch (e: any) {
      expect(String(e)).to.match(/ConstraintSeeds|ConstraintTokenOwner|2006|2015/);
    }
  });

  it("неделя 10: Alice выводит всё и получает свои 1000 + доход 100", async () => {
    const before = await bal(ata(mint, alice.publicKey));
    await withdraw(alice, 1_000);
    expect((await bal(ata(mint, alice.publicKey))) - before).to.eq(1_100);
    expect(await bal(depositVault)).to.eq(0);
  });
});

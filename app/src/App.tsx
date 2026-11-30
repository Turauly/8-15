import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  IS_LOCAL,
  type Status,
  adminClosePosition,
  adminCollectFees,
  adminOpenPosition,
  adminSwap,
  deposit,
  DEPOSIT_MINT,
  explorerAddr,
  explorerTx,
  fetchStatus,
  makeProgram,
  withdraw,
} from "./vault";

type TxState = { kind: "idle" } | { kind: "pending"; label: string } | { kind: "ok"; label: string; sig: string } | { kind: "err"; label: string; msg: string };

const fmt = (n: number | null | undefined, d = 4) =>
  n == null ? "—" : n.toLocaleString("ru-RU", { maximumFractionDigits: d });

export default function App() {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const program = useMemo(
    () => makeProgram(connection, (wallet ?? { publicKey: undefined }) as any),
    [connection, wallet],
  );
  const [status, setStatus] = useState<Status | null | undefined>(undefined);
  const [tx, setTx] = useState<TxState>({ kind: "idle" });
  const [amount, setAmount] = useState("100");
  const [shares, setShares] = useState("");
  const [swapAmt, setSwapAmt] = useState("100");
  const [range, setRange] = useState("5");

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchStatus(program, wallet?.publicKey));
    } catch (e) {
      console.error(e);
      setStatus(null);
    }
  }, [program, wallet?.publicKey]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  async function run(label: string, fn: () => Promise<string | { sig: string }>) {
    if (!wallet) return;
    setTx({ kind: "pending", label });
    try {
      const r = await fn();
      setTx({ kind: "ok", label, sig: typeof r === "string" ? r : r.sig });
      await refresh();
    } catch (e: any) {
      console.error(e);
      const msg = e?.error?.errorMessage || e?.message || String(e);
      setTx({ kind: "err", label, msg });
    }
  }

  const s = status;
  const blocked = s?.hasPosition || (s?.inVaultB ?? 0) > 0;
  const busy = tx.kind === "pending";

  return (
    <div className="page">
      <header>
        <div>
          <h1>Liquidity Vault</h1>
          <p className="muted">
            Учебный vault на Solana {IS_LOCAL ? "localnet (Raydium из devnet)" : "devnet"} · Raydium CLMM ·{" "}
            <a href="./dashboard.html">RPC-дашборд →</a>
          </p>
        </div>
        <WalletMultiButton />
      </header>

      {s === undefined && <p className="muted">Загрузка…</p>}
      {s === null && <p className="err">Vault не найден в devnet. Сначала запустите scripts/w08_init_vault.ts.</p>}

      {s && (
        <>
          <section className="grid">
            <Stat label="В vault (токен A)" value={fmt(s.inVaultA)} />
            <Stat label="В vault (токен B)" value={fmt(s.inVaultB)} />
            <Stat label="Выпущено share" value={fmt(s.supply)} />
            <Stat label="Цена 1 share" value={`${fmt(s.sharePrice, 6)} A`} />
            <Stat label="Цена пула" value={s.poolPrice == null ? "—" : `${fmt(s.poolPrice, 6)} B/A`} />
            <Stat
              label="Позиция"
              value={s.position ? (s.position.inRange ? "в диапазоне ✓" : "вне диапазона") : "нет"}
              hint={s.position ? `тики ${s.position.tickLower} … ${s.position.tickUpper}` : undefined}
            />
          </section>

          {!wallet && <p className="muted">Подключите Phantom или Solflare (режим devnet), чтобы вносить и выводить.</p>}

          {wallet && s.user && (
            <section className="card">
              <h2>Мой счёт</h2>
              <div className="row">
                <span>Токен A на кошельке: <b>{fmt(s.user.tokenA)}</b></span>
                <span>Мои share: <b>{fmt(s.user.shares)}</b> (≈ {fmt(s.user.shares * s.sharePrice)} A)</span>
                <span>Внесено всего: <b>{fmt(s.user.card ? s.user.card.deposited.toNumber() / 1e6 : 0)}</b></span>
                <span>SOL: <b>{fmt(s.user.sol)}</b></span>
              </div>
              {blocked && (
                <p className="warn">Средства vault сейчас в позиции или во втором токене — вносить и выводить можно после того, как администратор закроет позицию и обменяет B обратно в A.</p>
              )}
              {s.user.tokenA === 0 && (
                <p className="warn">
                  На кошельке нет тестового токена A (<a href={explorerAddr(DEPOSIT_MINT)} target="_blank" rel="noreferrer">mint {DEPOSIT_MINT.toBase58().slice(0, 6)}…</a>).
                  Это учебный токен devnet: попросите администратора прислать его на адрес <b>{wallet.publicKey.toBase58()}</b>.
                </p>
              )}
              <div className="actions">
                <label>
                  Внести
                  <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
                </label>
                <button
                  disabled={busy || blocked || !(Number(amount) > 0) || Number(amount) > s.user.tokenA}
                  onClick={() => run("Депозит", () => deposit(program, wallet.publicKey, Number(amount)))}
                >
                  Внести
                </button>
                <label>
                  Вывести share
                  <input value={shares} placeholder={String(s.user.shares)} onChange={(e) => setShares(e.target.value)} inputMode="decimal" />
                </label>
                <button
                  disabled={busy || blocked || s.user.shares === 0}
                  onClick={() => run("Вывод", () => withdraw(program, wallet.publicKey, Number(shares || s.user!.shares)))}
                >
                  Вывести
                </button>
              </div>
            </section>
          )}

          {wallet && s.isAdmin && (
            <section className="card admin">
              <h2>Администратор</h2>
              {!s.hasPool && <p className="muted">Пул не подключён: запустите scripts/w12_set_pool.ts.</p>}
              {s.hasPool && (
                <>
                  <div className="actions">
                    <label>
                      Обмен, кол-во
                      <input value={swapAmt} onChange={(e) => setSwapAmt(e.target.value)} inputMode="decimal" />
                    </label>
                    <button disabled={busy || s.hasPosition} onClick={() => run("Обмен A→B", () => adminSwap(program, wallet.publicKey, Number(swapAmt), true))}>
                      A → B
                    </button>
                    <button disabled={busy || s.hasPosition} onClick={() => run("Обмен B→A (всё)", () => adminSwap(program, wallet.publicKey, "all", false))}>
                      Весь B → A
                    </button>
                  </div>
                  <div className="actions">
                    <label>
                      Диапазон ±%
                      <input value={range} onChange={(e) => setRange(e.target.value)} inputMode="decimal" />
                    </label>
                    <button disabled={busy || s.hasPosition} onClick={() => run("Открыть позицию", () => adminOpenPosition(program, wallet.publicKey, Number(range)))}>
                      Открыть позицию
                    </button>
                    <button disabled={busy || !s.hasPosition} onClick={() => run("Собрать комиссии", () => adminCollectFees(program, wallet.publicKey))}>
                      Собрать комиссии
                    </button>
                    <button disabled={busy || !s.hasPosition} onClick={() => run("Закрыть позицию", () => adminClosePosition(program, wallet.publicKey))}>
                      Закрыть позицию
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          <TxBanner tx={tx} />

          <footer className="muted">
            Программа: <a href={explorerAddr(program.programId)} target="_blank" rel="noreferrer">{program.programId.toBase58()}</a>
            {" · "}Vault: <a href={explorerAddr(s.pdas.vaultState)} target="_blank" rel="noreferrer">{s.pdas.vaultState.toBase58().slice(0, 8)}…</a>
          </footer>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat">
      <div className="muted small">{label}</div>
      <div className="value">{value}</div>
      {hint && <div className="muted small">{hint}</div>}
    </div>
  );
}

function TxBanner({ tx }: { tx: TxState }) {
  if (tx.kind === "idle") return null;
  if (tx.kind === "pending") return <div className="banner">⏳ {tx.label}: подпишите в кошельке и дождитесь подтверждения…</div>;
  if (tx.kind === "ok")
    return (
      <div className="banner ok">
        ✓ {tx.label}: <a href={explorerTx(tx.sig)} target="_blank" rel="noreferrer">транзакция в Explorer</a>
      </div>
    );
  return <div className="banner err">✗ {tx.label}: {tx.msg}</div>;
}

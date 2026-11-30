/**
 * RPC-дашборд (силлабус, неделя 10: «RPC, API и blockchain data»).
 * Любой адрес devnet: баланс SOL, SPL / Token-2022 токены, последние транзакции,
 * а для программы — активность по времени. Только чтение через JSON-RPC, кошелёк не нужен.
 */
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  clusterApiUrl,
  type ConfirmedSignatureInfo,
  type ParsedTransactionWithMeta,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import devnetState from "./generated/devnet-state.json";

const RPC = import.meta.env.VITE_RPC_URL || clusterApiUrl("devnet");
const IS_LOCAL = /localhost|127\.0\.0\.1/.test(RPC);
const conn = new Connection(RPC, "confirmed");
const Q = IS_LOCAL ? "cluster=custom&customUrl=http%3A%2F%2Flocalhost%3A8899" : "cluster=devnet";
const exTx = (s: string) => `https://explorer.solana.com/tx/${s}?${Q}`;
const exAddr = (a: string) => `https://explorer.solana.com/address/${a}?${Q}`;
const short = (s: string, n = 4) => `${s.slice(0, n)}…${s.slice(-n)}`;

const st = devnetState as Record<string, any>;
const PRESETS: { label: string; address: string }[] = [
  st.programId && { label: "Программа Liquidity Vault", address: st.programId },
  { label: "Raydium CLMM (devnet)", address: "DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH" },
  st.vaultState && { label: "VaultState", address: st.vaultState },
  st.pool && { label: "CLMM-пул A/B", address: st.pool },
  { label: "Кошелёк администратора", address: "9JSBbDT19aWVuSt9Eww1fWBPH9R1rirwKTYAP8Ri53QX" },
].filter(Boolean) as any;

const KNOWN_PROGRAMS: Record<string, string> = {
  "11111111111111111111111111111111": "System",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
  DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH: "Raydium CLMM",
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: "Metaplex",
  ...(st.programId ? { [st.programId]: "Liquidity Vault" } : {}),
};

type TokenRow = { mint: string; amount: number; decimals: number; program: "Token" | "Token-2022" };
type TxRow = {
  sig: string;
  slot: number;
  time: number | null;
  ok: boolean;
  fee: number;
  programs: string[];
  memo?: string | null;
};
type Data = {
  address: string;
  kind: string;
  sol: number;
  owner: string | null;
  dataLen: number;
  tokens: TokenRow[];
  txs: TxRow[];
  activity: { hour: string; count: number }[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRateLimit = (e: unknown) => /429|Too many requests/i.test(String((e as any)?.message ?? e));

/**
 * Публичный RPC devnet ограничивает частоту запросов (HTTP 429).
 * Поэтому запросы идут по одному, с паузой, а при 429 повторяются с нарастающей задержкой.
 */
async function rpc<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await sleep(120);
    try {
      return await fn();
    } catch (e) {
      if (attempt >= tries || !isRateLimit(e)) throw e;
      await sleep(1500 * attempt);
    }
  }
}

function friendlyError(e: unknown) {
  if (isRateLimit(e)) {
    return "Публичный RPC devnet временно ограничил число запросов. Подождите 10–20 секунд и нажмите «Показать» ещё раз.";
  }
  const msg = String((e as any)?.message ?? e);
  if (/Invalid public key|Non-base58/i.test(msg)) return "Неверный адрес: проверьте, что он скопирован полностью.";
  return msg;
}

async function loadNetwork() {
  const slot = await rpc(() => conn.getSlot());
  const epoch = await rpc(() => conn.getEpochInfo());
  const perf = await rpc(() => conn.getRecentPerformanceSamples(5));
  const version = await rpc(() => conn.getVersion());
  const tps = perf.length ? perf.reduce((s, p) => s + p.numTransactions / p.samplePeriodSecs, 0) / perf.length : 0;
  return { slot, epoch: epoch.epoch, epochPct: (epoch.slotIndex / epoch.slotsInEpoch) * 100, tps, version: version["solana-core"] };
}

async function loadAddress(address: string, limit: number): Promise<Data> {
  const pk = new PublicKey(address);
  const info = await rpc(() => conn.getAccountInfo(pk));
  const kind = !info
    ? "Пустой адрес"
    : info.executable
      ? "Программа"
      : info.owner.equals(PublicKey.default)
        ? "Кошелёк (System)"
        : `Аккаунт данных (${KNOWN_PROGRAMS[info.owner.toBase58()] ?? short(info.owner.toBase58())})`;

  const tokensOf = (programId: PublicKey) =>
    rpc(() => conn.getParsedTokenAccountsByOwner(pk, { programId })).catch(() => ({ value: [] as any[] }));
  const t1 = await tokensOf(TOKEN_PROGRAM_ID);
  const t2 = await tokensOf(TOKEN_2022_PROGRAM_ID);
  const tokens: TokenRow[] = [
    ...t1.value.map((a: any) => ({ ...a, program: "Token" as const })),
    ...t2.value.map((a: any) => ({ ...a, program: "Token-2022" as const })),
  ]
    .map((a: any) => {
      const p = a.account.data.parsed.info;
      return { mint: p.mint, amount: p.tokenAmount.uiAmount ?? 0, decimals: p.tokenAmount.decimals, program: a.program };
    })
    .sort((a, b) => b.amount - a.amount);

  const sigs: ConfirmedSignatureInfo[] = await rpc(() => conn.getSignaturesForAddress(pk, { limit }));
  // подробности — только для первых 10 (бесплатный RPC ограничивает частоту запросов)
  const detailed = sigs.slice(0, 10);
  const parsed: (ParsedTransactionWithMeta | null)[] = [];
  for (const s of detailed) {
    parsed.push(
      await rpc(() => conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 })).catch(() => null),
    );
  }
  const txs: TxRow[] = sigs.map((s, i) => {
    const p = parsed[i];
    const programs = p
      ? [...new Set(p.transaction.message.instructions.map((ix) => ix.programId.toBase58()))]
          .filter((id) => id !== "ComputeBudget111111111111111111111111111111")
          .map((id) => KNOWN_PROGRAMS[id] ?? short(id))
      : [];
    return { sig: s.signature, slot: s.slot, time: s.blockTime ?? null, ok: !s.err, fee: (p?.meta?.fee ?? 0) / LAMPORTS_PER_SOL, programs, memo: s.memo };
  });

  // активность: число транзакций по часам за период выборки
  const byHour = new Map<string, number>();
  for (const s of sigs) {
    if (!s.blockTime) continue;
    const d = new Date(s.blockTime * 1000);
    const key = `${d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${String(d.getHours()).padStart(2, "0")}:00`;
    byHour.set(key, (byHour.get(key) ?? 0) + 1);
  }
  const activity = [...byHour.entries()].map(([hour, count]) => ({ hour, count })).reverse();

  return {
    address,
    kind,
    sol: (info?.lamports ?? 0) / LAMPORTS_PER_SOL,
    owner: info ? info.owner.toBase58() : null,
    dataLen: info?.data.length ?? 0,
    tokens,
    txs,
    activity,
  };
}

const fmt = (n: number, d = 4) => n.toLocaleString("ru-RU", { maximumFractionDigits: d });

function Dashboard() {
  const [address, setAddress] = useState(PRESETS[0]?.address ?? "");
  const [limit, setLimit] = useState(50);
  const [data, setData] = useState<Data | null>(null);
  const [net, setNet] = useState<Awaited<ReturnType<typeof loadNetwork>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // показываем результат только последнего запроса (если успели нажать другой адрес)
  const reqId = useRef(0);
  const load = useCallback(async (a: string) => {
    const id = ++reqId.current;
    setBusy(true);
    setErr(null);
    try {
      const d = await loadAddress(a.trim(), limit);
      if (id === reqId.current) setData(d);
    } catch (e) {
      if (id === reqId.current) {
        setErr(friendlyError(e));
        setData(null);
      }
    } finally {
      if (id === reqId.current) setBusy(false);
    }
  }, [limit]);

  useEffect(() => {
    (async () => {
      await loadNetwork().then(setNet).catch(() => {});
      if (address) await load(address);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const maxAct = Math.max(1, ...(data?.activity.map((a) => a.count) ?? [1]));
  const okCount = data?.txs.filter((t) => t.ok).length ?? 0;

  return (
    <div className="page">
      <header>
        <div>
          <h1>Solana Dashboard</h1>
          <p className="muted">
            {IS_LOCAL ? "localnet" : "devnet"} · данные напрямую из JSON-RPC · <a href="./">← Liquidity Vault</a>
          </p>
        </div>
      </header>

      {net && (
        <section className="grid">
          <Stat label="Слот" value={fmt(net.slot, 0)} />
          <Stat label="Эпоха" value={`${net.epoch} · ${fmt(net.epochPct, 1)}%`} />
          <Stat label="TPS (среднее)" value={fmt(net.tps, 0)} />
          <Stat label="Версия ноды" value={net.version} />
        </section>
      )}

      <section className="card">
        <div className="actions">
          <label style={{ flex: 1 }}>
            Адрес (кошелёк, программа или аккаунт)
            <input style={{ width: "100%" }} value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label>
            Транзакций
            <input value={limit} onChange={(e) => setLimit(Number(e.target.value) || 20)} inputMode="numeric" />
          </label>
          <button disabled={busy} onClick={() => load(address)}>{busy ? "Загрузка…" : "Показать"}</button>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          {PRESETS.map((p) => (
            <a key={p.address} href="#" onClick={(e) => { e.preventDefault(); setAddress(p.address); load(p.address); }}>
              {p.label}
            </a>
          ))}
        </div>
      </section>

      {err && <div className="banner err">✗ {err}</div>}

      {data && (
        <>
          <section className="grid">
            <Stat label="Тип" value={data.kind} />
            <Stat label="Баланс SOL" value={fmt(data.sol)} />
            <Stat label="Токенов" value={String(data.tokens.length)} />
            <Stat label="Транзакций (выборка)" value={`${data.txs.length} · ✓ ${okCount}`} />
          </section>

          <section className="card">
            <h2>Аккаунт</h2>
            <div className="row">
              <span>Адрес: <a href={exAddr(data.address)} target="_blank" rel="noreferrer">{data.address}</a></span>
              {data.owner && <span>Owner: <b>{KNOWN_PROGRAMS[data.owner] ?? short(data.owner, 6)}</b></span>}
              <span>Размер данных: <b>{fmt(data.dataLen, 0)} байт</b></span>
            </div>
          </section>

          {data.activity.length > 0 && (
            <section className="card">
              <h2>Активность по часам</h2>
              <div className="bars">
                {data.activity.map((a) => (
                  <div key={a.hour} className="barrow">
                    <span className="muted small barlabel">{a.hour}</span>
                    <div className="bar" style={{ width: `${(a.count / maxAct) * 100}%` }} />
                    <span className="small">{a.count}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {data.tokens.length > 0 && (
            <section className="card">
              <h2>Токены</h2>
              <table>
                <thead><tr><th>Mint</th><th>Программа</th><th className="num">Баланс</th></tr></thead>
                <tbody>
                  {data.tokens.map((t) => (
                    <tr key={t.mint + t.program}>
                      <td><a href={exAddr(t.mint)} target="_blank" rel="noreferrer">{short(t.mint, 6)}</a></td>
                      <td>{t.program}</td>
                      <td className="num">{fmt(t.amount, t.decimals)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="card">
            <h2>Последние транзакции</h2>
            <table>
              <thead>
                <tr><th>Подпись</th><th>Время</th><th>Статус</th><th>Программы</th><th className="num">Комиссия, SOL</th></tr>
              </thead>
              <tbody>
                {data.txs.map((t) => (
                  <tr key={t.sig}>
                    <td><a href={exTx(t.sig)} target="_blank" rel="noreferrer">{short(t.sig, 6)}</a></td>
                    <td className="small">{t.time ? new Date(t.time * 1000).toLocaleString("ru-RU") : "—"}</td>
                    <td>{t.ok ? <span className="okc">✓</span> : <span className="err">✗</span>}</td>
                    <td className="small">{t.programs.join(", ") || <span className="muted">—</span>}</td>
                    <td className="num small">{t.fee ? fmt(t.fee, 6) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">Программы и комиссия загружаются для первых 15 транзакций (лимит бесплатного RPC).</p>
          </section>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="muted small">{label}</div>
      <div className="value" style={{ fontSize: 17 }}>{value}</div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Dashboard />);

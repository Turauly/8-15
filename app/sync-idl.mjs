// Копирует IDL/типы программы и адреса devnet в app/src/generated (после `anchor build`).
import fs from "fs";
const out = new URL("./src/generated/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => {
  const src = new URL(from, import.meta.url);
  if (fs.existsSync(src)) fs.copyFileSync(src, new URL(to, out));
  else console.warn("нет файла", from);
};
copy("../target/idl/liquidity_vault.json", "liquidity_vault.json");
copy("../target/types/liquidity_vault.ts", "liquidity_vault.ts");
copy("../scripts/devnet-state.json", "devnet-state.json");
copy("../scripts/localnet-state.json", "localnet-state.json");
for (const f of ["devnet-state.json", "localnet-state.json"]) {
  const p = new URL(f, out);
  if (!fs.existsSync(p)) fs.writeFileSync(p, "{}");
}
console.log("IDL и адреса скопированы в app/src/generated");

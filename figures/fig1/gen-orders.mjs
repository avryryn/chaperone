// Deterministic orders.csv / orders_q4.csv for Figure 1. The Q4 file is the same
// export after an upstream pipeline change that hits Breck et al.'s three most
// common anomalies: a missing column (amount_usd), new columns (amount, currency),
// and unexpected string values ("N/A" in quantity).
import { writeFileSync } from "node:fs";
let s = 42;
const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const N = 2000;
const NAMES = ["ada", "grace", "alan", "barbara", "edsger", "frances", "john", "radia", "ken", "margaret", "dennis", "leslie", "donald", "tony", "robin", "shafi"];
const DOMAINS = ["acme.com", "globex.io", "initech.co", "umbrella.org", "hooli.dev"];
const date = (m, i) => `2026-${String(m + Math.floor(i / (N / 3))).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;
function rows(q4) {
  const out = [];
  for (let i = 0; i < N; i++) {
    const qty = 1 + Math.floor(rand() * 20);
    const amt = (qty * (5 + rand() * 95)).toFixed(2);
    const r = {
      order_id: (q4 ? 50001 : 10001) + i,
      customer_email: `${pick(NAMES)}${Math.floor(rand() * 400)}@${pick(DOMAINS)}`,
      order_date: date(q4 ? 10 : 7, i),
      region: pick(["AMER", "AMER", "EMEA", "APAC"]),
      quantity: q4 && i % 97 === 13 ? "N/A" : String(qty),
    };
    if (q4) { r.amount = amt; r.currency = pick(["USD", "USD", "EUR", "GBP"]); }
    else r.amount_usd = amt;
    r.is_refunded = rand() < 0.04 ? "true" : "false";
    out.push(r);
  }
  return out;
}
const csv = (rs) => [Object.keys(rs[0]).join(","), ...rs.map((r) => Object.values(r).join(","))].join("\n") + "\n";
const dir = new URL("../../src/data/", import.meta.url);
writeFileSync(new URL("orders.csv", dir), csv(rows(false)));
writeFileSync(new URL("orders_q4.csv", dir), csv(rows(true)));

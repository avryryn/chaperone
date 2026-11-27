// Latency benchmark for the writing sample (Emmanuel 09-16: keystroke latency on
// large data). Headless: times the core passes, not Monaco rendering or DOM.
//
//   npx vite-node bench/latency.ts            # default sizes
//   npx vite-node bench/latency.ts 1000 50000 # custom row counts
//
// Phases, mirroring what the UI runs today (main.ts + ui/notebook.ts):
//   load      parseCSV + inferFrame                 (file open / swap)
//   check     parse + buildInfoMap, all cells       (schema-only, row-independent)
//   eval      evalProgram, all cells                (row-dependent)
//   trace     traceColumn for every column          (schema panel)
//   drift     diffSchema + diffMarks, all cells     (swap banner)
//   key-before one edit before the schema cache: 4x inferFrame (activeData was
//             called by recompute, renderResults, updateDrift, updateSchemaPanel)
//             + check + eval + trace + drift
//   keystroke one edit now (schema cached per data change): check + eval + drift
//   swap      switch to the next quarter's file: infer + trace + check + eval + drift
// Reported against Card et al.'s 0.1 s / 1 s bands (see notes/writing-sample-s3-facts.md).

import { parseCSV, inferFrame, traceColumn, type Row } from "../src/core/infer";
import { parse } from "../src/core/parse";
import { buildInfoMap } from "../src/core/statics";
import { evalProgram } from "../src/core/eval";
import { diffSchema, diffMarks } from "../src/core/drift";
import type { FrameType, SchemaType } from "../src/core/schema";

// The script of Section 3 of the writing sample.
const CELLS = [
  `df = pd.read_csv("orders.csv")`,
  `revenue = df.groupby("region")["amount_usd"].sum()`,
  `units = df.groupby("region")["quantity"].sum()`,
];
const REGIONS = ["AMER", "AMER", "EMEA", "APAC"];
const CURRENCIES = ["USD", "USD", "EUR", "GBP"];

// Same columns as data/orders.csv. q4 = true makes the next quarter's export,
// with the changes of data/orders_q4.csv: amount_usd replaced by amount and
// currency, and about 1% of quantities written as "N/A".
function synth(n: number, q4: boolean, seed = 1): string {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const lines = [
    q4
      ? "order_id,customer_email,order_date,region,quantity,amount,currency,is_refunded"
      : "order_id,customer_email,order_date,region,quantity,amount_usd,is_refunded",
  ];
  for (let i = 0; i < n; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    const qty = 1 + Math.floor(rnd() * 20);
    const amt = (qty * (5 + rnd() * 95)).toFixed(2);
    const q = q4 && i % 97 === 13 ? "N/A" : String(qty);
    const money = q4 ? `${amt},${CURRENCIES[i % 4]}` : amt;
    lines.push(
      `${10000 + i},user${i}@example.com,2026-01-${day},${REGIONS[i % 4]},${q},${money},${rnd() < 0.04}`,
    );
  }
  return lines.join("\n");
}

function time(fn: () => void, runs: number): { median: number; p95: number } {
  for (let i = 0; i < 2; i++) fn(); // warm up the JIT
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    xs.push(performance.now() - t);
  }
  xs.sort((a, b) => a - b);
  return { median: xs[Math.floor(runs / 2)], p95: xs[Math.min(runs - 1, Math.floor(runs * 0.95))] };
}

const band = (ms: number) => (ms <= 100 ? "<0.1s" : ms <= 1000 ? "<1s" : ">1s");
const fmt = (r: { median: number; p95: number }) =>
  `${r.median.toFixed(1).padStart(9)} ${r.p95.toFixed(1).padStart(9)}`;

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const ROWS = sizes.length ? sizes : [12, 1_000, 10_000, 100_000];

console.log("phase       rows    median_ms    p95_ms  band(median)");
for (const n of ROWS) {
  const runs = n >= 100_000 ? 5 : 20;
  // Timed on the base file, which the script is written against; drift and
  // swap compare it with the next quarter's file.
  const baseText = synth(n, false);
  const quarterText = synth(n, true, 2);
  const rows: Row[] = parseCSV(baseText);
  const schema = inferFrame(rows);
  const qRows: Row[] = parseCSV(quarterText);
  const qSchema = inferFrame(qRows);
  const data = new Map([["orders.csv", { schema, rows }]]);
  const frames = new Map<string, FrameType>([["orders.csv", schema]]);
  const qFrames = new Map<string, FrameType>([["orders.csv", qSchema]]);
  const qData = new Map([["orders.csv", { schema: qSchema, rows: qRows }]]);
  const programs = CELLS.map(parse);
  const cols = [...schema.columns.keys()];

  const check = () => {
    const env = new Map<string, SchemaType>();
    for (const src of CELLS) buildInfoMap(parse(src), frames, env);
  };
  const evaluate = () => {
    const env = new Map();
    for (const p of programs) evalProgram(p, data, new Map(), env);
  };
  const trace = () => {
    for (const c of cols) traceColumn(c, rows.map((r) => r[c]));
  };
  const drift = () => {
    diffSchema(schema, qSchema);
    const eb = new Map<string, SchemaType>(), ea = new Map<string, SchemaType>();
    for (const p of programs) diffMarks(p, frames, qFrames, eb, ea);
  };
  // A swap to the next quarter's file, as main.ts does it: rows are already
  // parsed, so re-infer, re-trace, then re-check, re-evaluate, and diff.
  const swap = () => {
    const sc = inferFrame(qRows);
    for (const c of sc.columns.keys()) traceColumn(c, qRows.map((r) => r[c]));
    const fr = new Map<string, FrameType>([["orders.csv", sc]]);
    const env = new Map<string, SchemaType>();
    for (const src of CELLS) buildInfoMap(parse(src), fr, env);
    const venv = new Map();
    for (const p of programs) evalProgram(p, qData, new Map(), venv);
    drift();
  };

  const results: [string, { median: number; p95: number }][] = [
    ["load", time(() => inferFrame(parseCSV(baseText)), runs)],
    ["check", time(check, runs)],
    ["eval", time(evaluate, runs)],
    ["trace", time(trace, runs)],
    ["drift", time(drift, runs)],
    // Before the 2026-11-21 schema cache: 4x re-inference + full trace per edit.
    ["key-before", time(() => {
      for (let i = 0; i < 4; i++) inferFrame(rows);
      check(); evaluate(); trace(); drift();
    }, runs)],
    // Now: schema and schema panel are cached per data change.
    ["keystroke", time(() => { check(); evaluate(); drift(); }, runs)],
    ["swap", time(swap, runs)],
  ];
  for (const [name, r] of results)
    console.log(`${name.padEnd(9)} ${String(n).padStart(7)} ${fmt(r)}  ${band(r.median)}`);
}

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
// Reported against Card et al.'s 0.1 s / 1 s bands (see notes/writing-sample-s3-facts.md).

import { parseCSV, inferFrame, traceColumn, type Row } from "../src/core/infer";
import { parse } from "../src/core/parse";
import { buildInfoMap } from "../src/core/statics";
import { evalProgram } from "../src/core/eval";
import { diffSchema, diffMarks } from "../src/core/drift";
import type { FrameType, SchemaType } from "../src/core/schema";

const CELLS = [
  `df = load("sales.csv")`,
  `revenue = df.groupby("region")["amount_usd"].sum()`,
  `avg_ticket = df.groupby("region")["amount_usd"].mean()`,
  `email_blob = df.groupby("region")["customer_email"].sum()`,
];
const REGIONS = ["NA", "EU", "APAC", "LATAM"];

// Same columns as data/sales.csv. blankRate > 0 makes the "quarterly file":
// amount_usd gets blanks, which is what flips the nullable-aggregation warning.
function synth(n: number, blankRate: number, seed = 1): string {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const lines = ["order_id,customer_email,order_date,amount_usd,region,is_refunded"];
  for (let i = 0; i < n; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    const amt = rnd() < blankRate ? "" : (rnd() * 500).toFixed(2);
    lines.push(
      `${1000 + i},user${i}@example.com,2026-01-${day},${amt},${REGIONS[i % 4]},${rnd() < 0.05}`,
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
  const baseText = synth(n, 0);
  const quarterText = synth(n, 0.02, 2);
  const rows: Row[] = parseCSV(quarterText);
  const schema = inferFrame(rows);
  const baseSchema = inferFrame(parseCSV(baseText));
  const data = new Map([["sales.csv", { schema, rows }]]);
  const frames = new Map<string, FrameType>([["sales.csv", schema]]);
  const before = new Map<string, FrameType>([["sales.csv", baseSchema]]);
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
    diffSchema(baseSchema, schema);
    const eb = new Map<string, SchemaType>(), ea = new Map<string, SchemaType>();
    for (const p of programs) diffMarks(p, before, frames, eb, ea);
  };

  const results: [string, { median: number; p95: number }][] = [
    ["load", time(() => inferFrame(parseCSV(quarterText)), runs)],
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
  ];
  for (const [name, r] of results)
    console.log(`${name.padEnd(9)} ${String(n).padStart(7)} ${fmt(r)}  ${band(r.median)}`);
}

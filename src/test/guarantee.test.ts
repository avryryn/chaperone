// The relative guarantee stated in the writing sample (Section 4.3): for the
// fragment with typing rules, a complete script that checks with no error
// marks against the schema derived from a file F only references columns F
// has, and only aggregates columns whose non-blank values are all numbers or
// booleans. Checked by enumerating scripts over every column name in the
// bundled files (plus one that exists nowhere) against every file.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inferFrame, parseCSV, type Row } from "../core/infer";
import { parse } from "../core/parse";
import { buildInfoMap } from "../core/statics";

const dir = fileURLToPath(new URL("../data/", import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith(".csv"));
const datasets: { name: string; rows: Row[]; overrides?: Map<string, Set<string>> }[] = files.map(
  (f) => ({ name: f, rows: parseCSV(readFileSync(dir + f, "utf8")) }),
);
// The repaired quarterly file of Section 3.4.
datasets.push({
  name: "orders_q4.csv + N/A as null",
  rows: datasets.find((d) => d.name === "orders_q4.csv")!.rows,
  overrides: new Map([["quantity", new Set(["N/A"])]]),
});

const names = [...new Set(datasets.flatMap((d) => Object.keys(d.rows[0])))].concat("nope");
const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const WARNINGS = new Set(["nullable-aggregation", "high-cardinality-key"]);

type Script = { src: string; refs: string[]; agg: string | null; aggFrame: boolean; never?: boolean };

function scripts(): Script[] {
  const out: Script[] = [];
  const L = `df = pd.read_csv("f.csv")\n`;
  for (const op of ["sum", "mean"]) {
    for (const c of names) {
      out.push({ src: L + `x = df["${c}"].${op}()`, refs: [c], agg: c, aggFrame: false });
      out.push({ src: L + `col = df["${c}"]\nx = col.${op}()`, refs: [c], agg: c, aggFrame: false });
      // Shapes that must never check clean: a bare string aggregated with no
      // frame in scope, and a pick from a file other than F.
      out.push({ src: `x = "${c}".${op}()`, refs: [], agg: null, aggFrame: false, never: true });
      out.push({ src: L + `y = "${c}"\nx = y.${op}()`, refs: [], agg: null, aggFrame: false, never: true });
      out.push({ src: `x = pd.read_csv("other.csv")["${c}"].${op}()`, refs: [], agg: null, aggFrame: false, never: true });
      for (const k of names) {
        out.push({ src: L + `x = df.groupby("${k}")["${c}"].${op}()`, refs: [k, c], agg: c, aggFrame: false });
        out.push({ src: L + `g = df.groupby("${k}")\nx = g["${c}"].${op}()`, refs: [k, c], agg: c, aggFrame: false });
      }
    }
    for (const k of names)
      out.push({ src: L + `x = df.groupby("${k}").${op}()`, refs: [k], agg: null, aggFrame: true });
  }
  for (const c of names) {
    out.push({ src: L + `x = df["${c}"]`, refs: [c], agg: null, aggFrame: false });
    out.push({ src: L + `x = df.groupby("${c}")`, refs: [c], agg: null, aggFrame: false });
  }
  return out;
}

// CLEAN_PAIRS=out.json writes every clean (script, file) pair so that
// src/test/pandas-oracle.py can run each one in real pandas.
const cleanPairs: { file: string; nullAs?: Record<string, string[]>; src: string }[] = [];

describe("a clean check guarantees what the script references and aggregates", () => {
  const all = scripts();
  let totalClean = 0;
  it("enumerates 1,548 scripts, 108 built to fail", () => {
    expect(all.length).toBe(1548);
    expect(all.filter((s) => s.never).length).toBe(108);
  });
  for (const d of datasets) {
    it(d.name, () => {
      const schema = inferFrame(d.rows, d.overrides);
      const frames = new Map([["f.csv", schema]]);
      const header = new Set(Object.keys(d.rows[0]));
      const blank = (col: string, v: string) => v === "" || (d.overrides?.get(col)?.has(v) ?? false);
      const numericOrBool = (col: string) =>
        d.rows.every((r) => blank(col, r[col]) || NUMBER.test(r[col]) || r[col] === "true" || r[col] === "false");
      let clean = 0;
      for (const s of all) {
        const program = parse(s.src);
        const marks = [...buildInfoMap(program, frames).values()].flatMap((i) => i.marks);
        if (program.stmts.some((st) => st.trailing)) continue;
        if (marks.some((m) => !WARNINGS.has(m.kind))) continue; // not a clean check
        clean++;
        cleanPairs.push({
          file: d.name.replace(" + N/A as null", ""),
          nullAs: d.overrides && Object.fromEntries([...d.overrides].map(([c, v]) => [c, [...v]])),
          src: s.src,
        });
        for (const r of s.refs) expect(header.has(r), `${s.src}: references missing ${r}`).toBe(true);
        if (s.agg) expect(numericOrBool(s.agg), `${s.src}: aggregates non-numeric ${s.agg}`).toBe(true);
        expect(s.aggFrame, `${s.src}: aggregates a whole frame`).toBe(false);
        expect(s.never ?? false, `${s.src}: should not check clean`).toBe(false);
      }
      expect(clean).toBeGreaterThan(0); // the property is not vacuous
      totalClean += clean;
    });
  }
  it("1,128 of 13,932 script-file pairs check clean", () => {
    expect(all.length * datasets.length).toBe(13932);
    expect(totalClean).toBe(1128);
    if (process.env.CLEAN_PAIRS) writeFileSync(process.env.CLEAN_PAIRS, JSON.stringify(cleanPairs));
  });
});

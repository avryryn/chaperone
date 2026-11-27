// The relative guarantee stated in the writing sample (Section 4.3): for the
// fragment with typing rules, a complete script that checks with no error
// marks against the schema derived from a file F only references columns F
// has, and only aggregates columns whose non-blank values are all numbers or
// booleans. Checked by enumerating scripts over every column name in the
// bundled files (plus one that exists nowhere) against every file.

import { readdirSync, readFileSync } from "node:fs";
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

type Script = { src: string; refs: string[]; agg: string | null; aggFrame: boolean };

function scripts(): Script[] {
  const out: Script[] = [];
  const L = `df = pd.read_csv("f.csv")\n`;
  for (const op of ["sum", "mean"]) {
    for (const c of names) {
      out.push({ src: L + `x = df["${c}"].${op}()`, refs: [c], agg: c, aggFrame: false });
      out.push({ src: L + `col = df["${c}"]\nx = col.${op}()`, refs: [c], agg: c, aggFrame: false });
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

describe("a clean check guarantees what the script references and aggregates", () => {
  const all = scripts();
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
        for (const r of s.refs) expect(header.has(r), `${s.src}: references missing ${r}`).toBe(true);
        if (s.agg) expect(numericOrBool(s.agg), `${s.src}: aggregates non-numeric ${s.agg}`).toBe(true);
        expect(s.aggFrame, `${s.src}: aggregates a whole frame`).toBe(false);
      }
      expect(clean).toBeGreaterThan(0); // the property is not vacuous
    });
  }
});

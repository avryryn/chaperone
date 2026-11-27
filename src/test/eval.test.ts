// eval.test.ts — Checkpoint 1. Proves the dynamic half headless, before any UI:
// real per-group sums, the q4 data-swap skipping nulls, holes yielding
// structure-bearing partials (never a throw), and the non-numeric .sum() garbage
// that the type-error beat shows alongside the squiggle.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inferFrame, loadCSV, parseCSV } from "../core/infer";
import { parse } from "../core/parse";
import { evalProgram, type Value } from "../core/eval";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");

const DATA = new Map([
  ["sales.csv", loadCSV(read("sales.csv"))],
  ["sales_q4.csv", loadCSV(read("sales_q4.csv"))],
]);

const run = (src: string): Value => evalProgram(parse(src), DATA).last;
const holes = (src: string) => evalProgram(parse(src), DATA).holeEnvs;

/** Hand-compute the expected per-region sum straight from the fixture, so the
 *  assertion can't drift from the data (the spec's printed numbers are illustrative). */
function sumByRegion(file: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of parseCSV(read(file))) {
    if (r.amount_usd === "") continue; // .sum() skips blanks
    out.set(r.region, (out.get(r.region) ?? 0) + Number(r.amount_usd));
  }
  return out;
}

const SETUP = `df = pd.read_csv("sales.csv")\n`;

describe("real per-group sums", () => {
  const v = run(SETUP + `monthly = df.groupby("region")["amount_usd"].sum()`);
  const expected = sumByRegion("sales.csv");

  it("produces an aggregated keyed by region", () => {
    expect(v.kind).toBe("aggregated");
    if (v.kind !== "aggregated") return;
    expect(v.by).toBe("region");
    expect(new Set(v.perGroup.keys())).toEqual(new Set(expected.keys()));
  });

  it("each group's sum matches the fixture", () => {
    if (v.kind !== "aggregated") throw new Error("not aggregated");
    for (const [region, total] of expected)
      expect(v.perGroup.get(region)).toBeCloseTo(total, 2);
  });
});

describe("the data-swap beat — same code, q4 data skips the 3 nulls", () => {
  const v = run(
    `df = pd.read_csv("sales_q4.csv")\n` +
      `monthly = df.groupby("region")["amount_usd"].sum()`,
  );
  const expected = sumByRegion("sales_q4.csv");

  it("only NA and EU appear (q4 lost APAC)", () => {
    if (v.kind !== "aggregated") throw new Error("not aggregated");
    expect(new Set(v.perGroup.keys())).toEqual(new Set(["NA", "EU"]));
  });

  it("sums exclude the blank amount_usd cells", () => {
    if (v.kind !== "aggregated") throw new Error("not aggregated");
    for (const [region, total] of expected)
      expect(v.perGroup.get(region)).toBeCloseTo(total, 2);
  });
});

describe("holes yield structure-bearing partials, never a throw", () => {
  it("a column-pick hole keeps the region rows but fills ⬚ (null)", () => {
    const v = run(SETUP + `monthly = df.groupby("region")[].sum()`);
    expect(v.kind).toBe("aggregated");
    if (v.kind !== "aggregated") return;
    expect(v.by).toBe("region");
    expect([...v.perGroup.values()].every((x) => x === null)).toBe(true);
    expect(v.perGroup.size).toBeGreaterThan(0);
  });

  it("captures the live frame as the hole's env (the closure)", () => {
    const env = holes(SETUP + `monthly = df.groupby("region")[].sum()`);
    const captured = [...env.values()];
    expect(captured.some((v) => v.kind === "grouped" && v.by === "region")).toBe(true);
  });

  it("a groupby() with no key is a hole closing over the live frame", () => {
    const v = run(SETUP + `monthly = df.groupby()`);
    expect(v.kind).toBe("hole");
    if (v.kind !== "hole") return;
    expect(v.env.kind).toBe("frame");
  });
});

describe("the inspector→pane preview — filling a hole runs the pipeline live", () => {
  // The hovered candidate is fed in as `fills: holeId → column`, exactly what the
  // inspector does on hover. Find the hole id from the captured envs so the test
  // tracks the parser, not a hardcoded number.
  const src = SETUP + `monthly = df.groupby("region")[].sum()`;
  const program = parse(src);
  const { holeEnvs } = evalProgram(program, DATA);
  const pickHole = [...holeEnvs].find(([, e]) => e.kind === "grouped")![0];
  const fill = (col: string) =>
    evalProgram(program, DATA, new Map([[pickHole, col]])).last;

  it("hovering amount_usd previews the real per-group sums", () => {
    const v = fill("amount_usd");
    expect(v.kind).toBe("aggregated");
    if (v.kind !== "aggregated") return;
    for (const [region, total] of sumByRegion("sales.csv"))
      expect(v.perGroup.get(region)).toBeCloseTo(total, 2);
  });

  it("hovering customer_email previews the email garbage (the type-error beat)", () => {
    const v = fill("customer_email");
    expect(v.kind).toBe("aggregated");
    if (v.kind !== "aggregated") return;
    expect(v.perGroup.get("NA")).toContain("@");
  });

  it("filling a groupby-key hole previews the grouped frame", () => {
    const keyProgram = parse(SETUP + `g = df.groupby()`);
    const keyEnvs = evalProgram(keyProgram, DATA).holeEnvs;
    const keyHole = [...keyEnvs].find(([, e]) => e.kind === "frame")![0];
    const v = evalProgram(keyProgram, DATA, new Map([[keyHole, "region"]])).last;
    expect(v.kind).toBe("grouped");
    if (v.kind !== "grouped") return;
    expect(v.by).toBe("region");
  });
});

describe("the type-error beat — non-numeric .sum() shows the garbage", () => {
  const v = run(SETUP + `monthly = df.groupby("region")["customer_email"].sum()`);

  it("concatenates the emails per group (no throw)", () => {
    expect(v.kind).toBe("aggregated");
    if (v.kind !== "aggregated") return;
    const na = v.perGroup.get("NA");
    expect(typeof na).toBe("string");
    expect(na).toContain("@");
  });
});

describe("a 'treat as null' coercion reaches .sum()", () => {
  // Inference skips "n/a" once it's coerced to null; aggregation must too, or
  // the column types as currency but its group sums to NaN.
  it("skips the coerced cell, same as inference", () => {
    const rows = parseCSV("region,amount_usd\nNA,10.00\nEU,n/a\nEU,5.50\nNA,2.25");
    const schema = inferFrame(rows, new Map([["amount_usd", new Set(["n/a"])]]));
    expect(schema.columns.get("amount_usd")!.elem.kind).toBe("currency");
    const data = new Map([["t.csv", { schema, rows }]]);
    const v = evalProgram(parse(`pd.read_csv("t.csv").groupby("region")["amount_usd"].sum()`), data).last;
    if (v.kind !== "aggregated") throw new Error("not aggregated");
    expect(v.perGroup.get("EU")).toBe(5.5);
    expect(v.perGroup.get("NA")).toBe(12.25);
  });
});

// matched.test.ts — the soundness evidence (item D). The key/sum verdicts must
// carry the data-derived count that justifies them (cardinality behind "good
// key", the null tally behind a nullable .sum()), so a reviewer sees WHY a
// column earned its label, not just the heuristic's word for it. Pure: builds
// real ColumnTypes from the fixtures, no Monaco.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCSV, inferColumn } from "../core/infer";
import { keyAnnotation, sumAnnotation } from "../core/matched";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");

const col = (file: string, name: string) =>
  loadCSV(read(file)).schema.columns.get(name)!;

describe("keyAnnotation surfaces the cardinality behind the verdict", () => {
  it("a categorical reads as a good key with its distinct count", () => {
    const a = keyAnnotation(col("sales.csv", "region"));
    expect(a.rank).toBe("good");
    expect(a.evidence).toBe("3 of 12 distinct");
  });

  it("a unique id reads as high cardinality, with the count that proves it", () => {
    const a = keyAnnotation(col("sales.csv", "order_id"));
    expect(a.rank).toBe("warn");
    expect(a.evidence).toBe("12 of 12 distinct");
  });
});

describe("sumAnnotation surfaces the null tally behind a nullable column", () => {
  it("a nullable currency column notes the nulls .sum() skips", () => {
    const a = sumAnnotation(col("sales_q4.csv", "amount_usd"));
    expect(a.ok).toBe(true);
    expect(a.evidence).toBe("skips 3 nulls");
  });

  it("a complete currency column carries no null evidence", () => {
    const a = sumAnnotation(col("sales.csv", "amount_usd"));
    expect(a.ok).toBe(true);
    expect(a.evidence).toBe("");
  });

  it("a non-numeric column is not summable", () => {
    const a = sumAnnotation(col("sales.csv", "customer_email"));
    expect(a.ok).toBe(false);
  });
});

describe("stress: evidence on the heuristic's edge cases", () => {
  it("an all-blank column has NO evidence — elem is unknown, not a vacuous Key", () => {
    // Detectors only see non-null values; with zero of them, nothing may accept
    // vacuously. The evidence string still carries the count that explains why.
    const c = inferColumn("notes", Array(12).fill(""));
    expect(c.elem.kind).toBe("unknown");
    expect(keyAnnotation(c).evidence).toBe("0 of 12 distinct");
  });

  it("an all-distinct date reads as high cardinality — the verdict may not contradict its own evidence", () => {
    // order_date in sales.csv is 12 of 12 distinct: grouping by it gives one
    // group per row, exactly like order_id. Before the fix the date kind
    // short-circuited to "good key" while displaying the same 12-of-12 count
    // that flags order_id — the verdict and its evidence disagreed on screen.
    const a = keyAnnotation(col("sales.csv", "order_date"));
    expect(a.rank).toBe("warn");
    expect(a.evidence).toBe("12 of 12 distinct");
  });

  it("a mid-cardinality numeric column gets no key verdict, yet evidence is still computed", () => {
    // ratio 8/12 sits in the dead band (not categorical/date/key, not <0.2 / >0.9),
    // so keyScore is 0 → no label shown. The inspector renders no verdict here;
    // this pins that the evidence string is still well-formed underneath.
    const c = inferColumn("quantity", ["1", "2", "2", "3", "3", "3", "4", "4", "5", "6", "7", "8"]);
    const a = keyAnnotation(c);
    expect(a.rank).toBe("none");
    expect(a.label).toBe("");
    expect(a.evidence).toBe("8 of 12 distinct");
  });
});

// statics.test.ts — Phase D checkpoint. Proves the whole live core headless,
// before Monaco: the email→.sum() mismatch, the groupby key ranking, the
// bidirectional numeric expectation at the column-pick, and the q4 data-swap
// turning the same code's amount_usd sum into a nullable warning.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inferFrameFromCSV } from "../core/infer";
import { parse, exprNodes, type Expr } from "../core/parse";
import { buildInfoMap } from "../core/statics";
import type { InfoExp } from "../core/info";
import { isNumericElem } from "../core/schema";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");

const FRAMES = new Map([
  ["sales.csv", inferFrameFromCSV(read("sales.csv"))],
  ["sales_q4.csv", inferFrameFromCSV(read("sales_q4.csv"))],
]);

/** Parse + analyze a snippet, returning a lookup over its nodes. */
function analyze(src: string) {
  const program = parse(src);
  const info = buildInfoMap(program, FRAMES);
  const nodes = [...exprNodes(program)];
  const infoOf = (n: Expr): InfoExp => {
    const e = info.get(n.id);
    if (!e) throw new Error(`no info for node ${n.id}`);
    return e;
  };
  return {
    info,
    str: (value: string) => nodes.find((n) => n.kind === "str" && n.value === value)!,
    hole: () => nodes.find((n) => n.kind === "hole")!,
    sum: () => nodes.find((n) => n.kind === "call" && n.method === "sum")!,
    groupby: () => nodes.find((n) => n.kind === "call" && n.method === "groupby")!,
    infoOf,
  };
}

const SETUP = `df = pd.read_csv("sales.csv")\n`;

describe("email into .sum() — caught before running", () => {
  const a = analyze(
    SETUP + `monthly = df.groupby("region")["customer_email"].sum()`,
  );

  it("the customer_email pick carries an expectation-mismatch", () => {
    const marks = a.infoOf(a.str("customer_email")).marks;
    const mismatch = marks.find((m) => m.kind === "expectation-mismatch");
    expect(mismatch).toBeDefined();
  });

  it("the mismatch suggests a numeric column (amount_usd)", () => {
    const mismatch = a
      .infoOf(a.str("customer_email"))
      .marks.find((m) => m.kind === "expectation-mismatch");
    expect(mismatch && "hint" in mismatch && mismatch.hint).toContain("amount_usd");
  });
});

describe("amount_usd into .sum() — no complaint", () => {
  const a = analyze(SETUP + `monthly = df.groupby("region")["amount_usd"].sum()`);

  it("the amount_usd pick has no expectation-mismatch", () => {
    const marks = a.infoOf(a.str("amount_usd")).marks;
    expect(marks.some((m) => m.kind === "expectation-mismatch")).toBe(false);
  });
});

describe("groupby key ranking (low cardinality over unique columns)", () => {
  const a = analyze(SETUP + `monthly = df.groupby()`);
  const labels = a.infoOf(a.hole()).dotLabels;

  it("ranks the columns that actually repeat first (region, is_refunded)", () => {
    // order_date is typed Date but is 12-of-12 distinct in sales.csv, so it
    // ranks with the unique keys — cardinality outranks the elem kind.
    expect(labels.slice(0, 2)).toEqual(["region", "is_refunded"]);
  });

  it("ranks the unique key, email, and all-distinct date last", () => {
    expect(labels.indexOf("region")).toBeLessThan(labels.indexOf("order_id"));
    expect(labels.indexOf("region")).toBeLessThan(labels.indexOf("customer_email"));
    expect(labels.indexOf("region")).toBeLessThan(labels.indexOf("order_date"));
  });

  it("the hole expects a column name", () => {
    expect(a.infoOf(a.hole()).ana.kind).toBe("column-name");
  });
});

describe("a typed high-cardinality groupby key keeps its warning", () => {
  it("groupby('order_id') carries a high-cardinality-key mark on the call", () => {
    // The inspector says "⚠ high cardinality" while the hole is open; typing
    // the bad candidate must not silently dismiss that judgment.
    const a = analyze(SETUP + `monthly = df.groupby("order_id")`);
    const call = a.infoOf(a.groupby());
    expect(call.marks).toContainEqual({
      kind: "high-cardinality-key",
      column: "order_id",
      cardinality: 12,
      rows: 12,
    });
  });

  it("groupby('region') carries no such mark", () => {
    const a = analyze(SETUP + `monthly = df.groupby("region")`);
    expect(a.infoOf(a.groupby()).marks).toEqual([]);
  });
});

describe("bidirectional expectation at the [.] pick feeding .sum()", () => {
  const frame = FRAMES.get("sales.csv")!;
  const a = analyze(SETUP + `monthly = df.groupby("region")[].sum()`);
  const hole = a.infoOf(a.hole());

  it("the hole's expectation is 'numeric column' (from downstream .sum)", () => {
    expect(hole.ana.kind).toBe("numeric-column");
  });

  it("ranks numeric columns first in the completion list", () => {
    const first = hole.dotLabels[0];
    expect(isNumericElem(frame.columns.get(first)!.elem)).toBe(true);
    expect(hole.dotLabels.indexOf("amount_usd")).toBeLessThan(
      hole.dotLabels.indexOf("customer_email"),
    );
  });

  it("ranks a measure ahead of a key, so order_id is not the top suggestion", () => {
    expect(hole.dotLabels[0]).toBe("amount_usd");
    expect(hole.dotLabels.indexOf("amount_usd")).toBeLessThan(hole.dotLabels.indexOf("order_id"));
  });
});

describe("the data-swap beat — same code, q4 data", () => {
  const a = analyze(
    `df = pd.read_csv("sales_q4.csv")\n` +
      `monthly = df.groupby("region")["amount_usd"].sum()`,
  );

  it("amount_usd is no longer a hard error (still numeric)", () => {
    const marks = a.infoOf(a.str("amount_usd")).marks;
    expect(marks.some((m) => m.kind === "expectation-mismatch")).toBe(false);
  });

  it(".sum() warns it will skip the 3 nulls", () => {
    const warn = a
      .infoOf(a.sum())
      .marks.find((m) => m.kind === "nullable-aggregation");
    expect(warn).toMatchObject({ column: "amount_usd", nulls: 3 });
  });
});

describe("an unbound variable gets its own mark, not an unknown-column mark", () => {
  const a = analyze(`y.sum()`);
  const v = [...exprNodes(parse(`y.sum()`))].find((n) => n.kind === "var");
  it("marks y as unbound", () => {
    const marks = [...a.info.values()].flatMap((i) => i.marks);
    expect(marks.some((m) => m.kind === "unbound-name" && m.name === "y")).toBe(true);
    expect(marks.some((m) => m.kind === "free-column")).toBe(false);
    expect(v).toBeDefined();
  });
});

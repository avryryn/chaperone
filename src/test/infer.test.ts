// infer.test.ts — Phase B checkpoint. Asserts the two fixtures produce exactly
// the type table in live-schema-holes.md, and that the q4 swap is visible at
// the schema level (nullable amount, APAC gone). Runs headless — no editor.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  inferColumn,
  inferFrame,
  inferFrameFromCSV,
  parseCSV,
  traceColumn,
  type Derivation,
  type DetectorAttempt,
} from "../core/infer";
import type { ColumnType, FrameType } from "../core/schema";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");

const col = (frame: FrameType, name: string): ColumnType => {
  const c = frame.columns.get(name);
  if (!c) throw new Error(`no column ${name}`);
  return c;
};

describe("sales.csv — the seed's type table", () => {
  const frame = inferFrameFromCSV(read("sales.csv"));

  it("order_id : Key[int] (unique, non-null)", () => {
    const c = col(frame, "order_id");
    expect(c.elem).toEqual({ kind: "key", of: { kind: "int" } });
    expect(c.nullable).toBe(false);
  });

  it("customer_email : Email", () => {
    expect(col(frame, "customer_email").elem).toEqual({ kind: "email" });
  });

  it("order_date : Date", () => {
    expect(col(frame, "order_date").elem).toEqual({ kind: "date" });
  });

  it("amount_usd : Currency[USD] (>=0), non-null", () => {
    const c = col(frame, "amount_usd");
    expect(c.elem).toEqual({ kind: "currency", iso: "USD", nonNegative: true });
    expect(c.nullable).toBe(false);
  });

  it("region : Categorical{NA, EU, APAC}", () => {
    const c = col(frame, "region");
    expect(c.elem).toEqual({
      kind: "categorical",
      domain: ["APAC", "EU", "NA"],
    });
    expect(c.cardinality).toBe(3);
  });

  it("is_refunded : Bool", () => {
    expect(col(frame, "is_refunded").elem).toEqual({ kind: "bool" });
  });
});

describe("sales_q4.csv — the data moved", () => {
  const frame = inferFrameFromCSV(read("sales_q4.csv"));

  it("amount_usd is now NULLABLE (refunds left blanks)", () => {
    const c = col(frame, "amount_usd");
    expect(c.elem).toMatchObject({ kind: "currency", iso: "USD" });
    expect(c.nullable).toBe(true);
  });

  it("region lost APAC → Categorical{NA, EU}", () => {
    const c = col(frame, "region");
    expect(c.elem).toEqual({ kind: "categorical", domain: ["EU", "NA"] });
  });

  it("order_id stays Key[int]", () => {
    expect(col(frame, "order_id").elem).toEqual({
      kind: "key",
      of: { kind: "int" },
    });
  });
});

describe("cascade edge cases — no vacuous refinements", () => {
  it("an all-blank column is unknown: zero evidence types nothing", () => {
    const c = inferColumn("notes", ["", "", ""]);
    expect(c.elem.kind).toBe("unknown");
    expect(c.nullable).toBe(true);
    expect(c.cardinality).toBe(0);
  });

  it("a single value is not a Key — uniqueness of one is no claim", () => {
    expect(inferColumn("x", ["7"]).elem).toEqual({ kind: "int" });
  });

  it("a column with blanks is never a Key (a key must be non-null)", () => {
    const c = inferColumn("id", ["1", "", "3", "", "5"]);
    expect(c.elem).toEqual({ kind: "int" });
    expect(c.nullable).toBe(true);
  });

  it("Key is row-order independent: shuffled unique ints still qualify", () => {
    expect(inferColumn("id", ["3", "1", "5", "2", "4"]).elem).toEqual({
      kind: "key",
      of: { kind: "int" },
    });
  });

  it("a whole-number count named `total_items` is an int, not Currency", () => {
    // The name matches the currency convention, but the values carry no money
    // shape (no decimals) — the name alone must not mint a Currency type.
    const c = inferColumn("total_items", ["2", "1", "5", "3", "2", "1"]);
    expect(c.elem).toEqual({ kind: "int" });
  });

  it("decimal values named `refund_usd` stay Currency (negatives allowed)", () => {
    const c = inferColumn("refund_usd", ["0.00", "-149.00", "0.00", "-42.00"]);
    expect(c.elem).toEqual({ kind: "currency", iso: "USD", nonNegative: false });
  });
});

// The schema panel's "treat as null" action: a rejected detector's culprit value
// gets coerced to null and the cascade re-runs. Value-content-keyed, so it's
// scoped per column even when the same literal text appears elsewhere.
describe("null-value coercion — treating specific text as null re-runs the cascade", () => {
  const cells = ["19.99", "n/a", "30.00"];
  const naIsNull = new Set(["n/a"]);

  it("inferColumn: 'n/a' rejects Currency until coerced to null", () => {
    expect(inferColumn("amount_usd", cells).elem).toEqual({ kind: "string" });
    const c = inferColumn("amount_usd", cells, naIsNull);
    expect(c.elem).toEqual({ kind: "currency", iso: "USD", nonNegative: true });
    expect(c.nullable).toBe(true);
    expect(c.nulls).toBe(1);
  });

  it("traceColumn: the coerced value's row shows up in `nulls`, not as a culprit", () => {
    const d = traceColumn("amount_usd", cells, naIsNull);
    expect(d.nulls).toEqual([1]);
    expect(d.attempts.find((a) => a.name === "Currency")!.verdict).toBe("winner");
  });

  it("inferFrame: overrides are per-column, keyed by column name", () => {
    const rows = [
      { amount_usd: "19.99", region: "n/a" },
      { amount_usd: "n/a", region: "EU" },
    ];
    const frame = inferFrame(rows, new Map([["amount_usd", new Set(["n/a"])]]));
    expect(frame.columns.get("amount_usd")!.nullable).toBe(true);
    // region's "n/a" is untouched — no override registered for that column.
    expect(frame.columns.get("region")!.cardinality).toBe(2);
  });
});

// sales_stream.csv is built for the sample-size-slider beat: amount_usd reads
// as whole-dollar Int while every visible row happens to be a whole number,
// then flips to Currency the instant a decimal-bearing row enters the sample —
// a real cascade result (detectCurrency requires >=1 decimal value), not a
// contrived one. Pinned here so a future edit to the fixture or the cascade
// can't silently move the flip row without a test noticing.
describe("sales_stream.csv — the sample-size beat: a real Int → Currency flip", () => {
  const rows = parseCSV(read("sales_stream.csv"));
  const amountsThrough = (n: number) => rows.slice(0, n).map((r) => r["amount_usd"]);

  it("amount_usd is Int through the first 24 rows (all whole dollars)", () => {
    expect(inferColumn("amount_usd", amountsThrough(24)).elem).toEqual({ kind: "int" });
  });

  it("amount_usd flips to Currency[USD] the moment row 25 (a decimal) is visible", () => {
    const c = inferColumn("amount_usd", amountsThrough(25));
    expect(c.elem).toEqual({ kind: "currency", iso: "USD", nonNegative: true });
  });

  it("order_id stays Key[int] at every sample size (no duplicates, all unique)", () => {
    expect(inferColumn("order_id", rows.slice(0, 5).map((r) => r["order_id"])).elem).toEqual({
      kind: "key",
      of: { kind: "int" },
    });
    expect(inferColumn("order_id", rows.map((r) => r["order_id"])).elem).toEqual({
      kind: "key",
      of: { kind: "int" },
    });
  });

  it("amount_usd is blocked from ever reading as Key (rows 0 and 1 both '100')", () => {
    expect(inferColumn("amount_usd", amountsThrough(2)).elem).not.toEqual(
      expect.objectContaining({ kind: "key" }),
    );
  });

  it("region stays Categorical{APAC, EU, LATAM, NA} across the full 40 rows", () => {
    const c = inferColumn("region", rows.map((r) => r["region"]));
    expect(c.elem).toEqual({
      kind: "categorical",
      domain: ["APAC", "EU", "LATAM", "NA"],
    });
  });
});

describe("parseCSV — quoted fields", () => {
  it("keeps commas inside double-quoted cells", () => {
    const rows = parseCSV('name,region\n"Lovelace, Ada",EU\n"Hopper, Grace",NA');
    expect(rows[0]["name"]).toBe("Lovelace, Ada");
    expect(rows[1]["name"]).toBe("Hopper, Grace");
    expect(rows[0]["region"]).toBe("EU");
  });

  it("unescapes doubled quotes inside a quoted cell", () => {
    const rows = parseCSV('note\n"she said ""hi"""');
    expect(rows[0]["note"]).toBe('she said "hi"');
  });

  it("sales_messy.csv round-trips its quoted customer_name column", () => {
    const rows = parseCSV(read("sales_messy.csv"));
    expect(rows[0]["customer_name"]).toBe("Lovelace, Ada");
    expect(rows[0]["region"]).toBe("NA"); // columns after the quotes stay aligned
  });
});

// The derivation trace is the explanatory twin of inferColumn: it must agree on
// the winner and record WHY each earlier rung was rejected, with the cell to
// blame — the structure inferColumn throws away.
describe("traceColumn agrees with inference and records the why", () => {
  const cellsOf = (csv: string, c: string) => parseCSV(csv).map((r) => r[c] ?? "");
  const trace = (csv: string, c: string) => traceColumn(c, cellsOf(csv, c));
  const attempt = (d: Derivation, name: string): DetectorAttempt =>
    d.attempts.find((a) => a.name === name)!;
  const sales = read("sales.csv");

  it("customer_email: Email wins; Key was rejected at the first cell", () => {
    const d = trace(sales, "customer_email");
    expect(attempt(d, "Email").verdict).toBe("winner");
    const key = attempt(d, "Key");
    expect(key.verdict).toBe("rejected");
    expect(key.culprit).toBe(true);
    expect(key.highlight).toEqual([0]); // ada@lovelace.io, row 0
    expect(key.detail).toContain("ada@lovelace.io");
    expect(attempt(d, "Currency").verdict).toBe("rejected"); // name doesn't match
    expect(attempt(d, "Date").verdict).toBe("not-reached"); // cascade stopped at Email
  });

  it("amount_usd: Currency wins, noting none are negative", () => {
    const cur = attempt(trace(sales, "amount_usd"), "Currency");
    expect(cur.verdict).toBe("winner");
    expect(cur.detail).toContain("none negative");
  });

  it("order_id: Key wins outright", () => {
    expect(attempt(trace(sales, "order_id"), "Key").verdict).toBe("winner");
  });

  it("region: Categorical wins after every value detector rejects it", () => {
    const d = trace(sales, "region");
    expect(attempt(d, "Categorical").verdict).toBe("winner");
    expect(attempt(d, "Int").verdict).toBe("rejected");
  });

  it("records the original indices of blank cells", () => {
    expect(traceColumn("note", ["a", "", "b", ""]).nulls).toEqual([1, 3]);
  });

  it("an all-blank column rejects every rung — no vacuous winner", () => {
    const d = traceColumn("notes", ["", "", ""]);
    expect(d.attempts.every((a) => a.verdict === "rejected")).toBe(true);
    expect(d.attempts[0].detail).toBe("no non-null values to judge");
    expect(d.nulls).toEqual([0, 1, 2]);
  });
});

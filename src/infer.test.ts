// infer.test.ts — Phase B checkpoint. Asserts the two fixtures produce exactly
// the type table in live-schema-holes.md, and that the q4 swap is visible at
// the schema level (nullable amount, APAC gone). Runs headless — no editor.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inferFrameFromCSV } from "./infer";
import type { ColumnType, FrameType } from "./schema";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./data/${name}`, import.meta.url)), "utf8");

const col = (frame: FrameType, name: string): ColumnType => {
  const c = frame.columns.get(name);
  if (!c) throw new Error(`no column ${name}`);
  return c;
};

describe("sales.csv — the seed's type table", () => {
  const frame = inferFrameFromCSV(read("sales.csv"));

  it("order_id : Key[int] (unique, non-null, monotonic)", () => {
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

// derivation.test.ts — the trace is the explanatory twin of inferColumn, so we
// assert it agrees on the winner and records WHY each earlier rung was rejected
// (with the cell to blame). The render is pure HTML, so we assert the glyphs and
// the data-highlight hook the host wires to.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCSV, traceColumn, type Derivation, type DetectorAttempt } from "./infer";
import { renderDerivation } from "./derivation";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./data/${name}`, import.meta.url)), "utf8");

const cellsOf = (csv: string, col: string) => parseCSV(csv).map((r) => r[col] ?? "");
const trace = (csv: string, col: string) => traceColumn(col, cellsOf(csv, col));
const attempt = (d: Derivation, name: string): DetectorAttempt =>
  d.attempts.find((a) => a.name === name)!;

describe("traceColumn agrees with inference and records the why", () => {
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
    const d = trace(sales, "amount_usd");
    const cur = attempt(d, "Currency");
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
});

describe("nullability is traced from the blank cells", () => {
  it("records the original indices of the blanks", () => {
    const d = traceColumn("note", ["a", "", "b", ""]);
    expect(d.nulls).toEqual([1, 3]);
    expect(renderDerivation(d)).toContain("2 blank cells");
  });
});

describe("renderDerivation", () => {
  const html = renderDerivation(trace(read("sales.csv"), "customer_email"));

  it("shows the verdict glyphs and the not-reached summary", () => {
    expect(html).toContain("✓"); // winner
    expect(html).toContain("✗"); // rejection
    expect(html).toContain("not reached");
  });

  it("exposes the data-highlight hook for cell glow", () => {
    expect(html).toContain('data-col="customer_email"');
    expect(html).toContain("data-highlight=");
  });
});

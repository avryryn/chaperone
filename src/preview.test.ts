// preview.test.ts — the Dataset tab's render is pure HTML, so we assert the
// strings: every column's inferred type label, the data-derived "why" evidence,
// and a sample cell from the raw rows. The end-to-end case runs the real
// inference over sales.csv so the type table matches what the app shows.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCSV } from "./infer";
import type { FrameType } from "./schema";
import { renderDatasetPreview } from "./preview";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./data/${name}`, import.meta.url)), "utf8");

describe("dataset preview, end to end over sales.csv", () => {
  const { schema, rows } = loadCSV(read("sales.csv"));
  const html = renderDatasetPreview(schema, rows);

  it("renders the inferred type for every column", () => {
    expect(html).toContain("Key[int]"); // order_id
    expect(html).toContain("Email"); // customer_email
    expect(html).toContain("Date"); // order_date
    expect(html).toContain("Currency[USD]"); // amount_usd
    expect(html).toContain("Categorical{APAC, EU, NA}"); // region (sorted)
    expect(html).toContain("Bool"); // is_refunded
  });

  it("shows the data-derived evidence behind each judgment", () => {
    expect(html).toContain("3 of 12 distinct"); // region cardinality
    expect(html).toContain("12 of 12 distinct"); // order_id (unique key)
  });

  it("includes a sample of the raw rows", () => {
    expect(html).toContain("ada@lovelace.io");
    expect(html).toContain("sample rows");
  });
});

describe("nullable evidence", () => {
  it("appends the null tally for a nullable column", () => {
    const schema: FrameType = {
      kind: "frame",
      columns: new Map([
        [
          "amount_usd",
          {
            kind: "column",
            elem: { kind: "currency", iso: "USD", nonNegative: true },
            nullable: true,
            nulls: 3,
            cardinality: 9,
            rows: 12,
          },
        ],
      ]),
    };
    const html = renderDatasetPreview(schema, []);
    expect(html).toContain("Currency[USD]");
    expect(html).toContain("9 of 12 distinct · 3 nulls");
  });

  it("uses the singular 'null' for a single null", () => {
    const schema: FrameType = {
      kind: "frame",
      columns: new Map([
        [
          "note",
          {
            kind: "column",
            elem: { kind: "string" },
            nullable: true,
            nulls: 1,
            cardinality: 5,
            rows: 6,
          },
        ],
      ]),
    };
    expect(renderDatasetPreview(schema, [])).toContain("· 1 null<");
  });
});

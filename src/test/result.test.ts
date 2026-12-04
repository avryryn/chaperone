// result.test.ts — Checkpoint 3. The pane render is pure HTML, so we assert the
// strings: the ⬚ gap before a pick, real numbers after, group sizes for a
// grouped frame, and "incomplete" for a bare hole. The end-to-end case runs the
// evaluator so the headline beat (gap → numbers) is covered through the seam.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCSV } from "../core/infer";
import { parse } from "../core/parse";
import { evalProgram, type Value } from "../core/eval";
import { renderResult } from "../ui/result";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");
const DATA = new Map([["sales.csv", loadCSV(read("sales.csv"))]]);
const render = (src: string) => renderResult(evalProgram(parse(src), DATA).last);

const SETUP = `df = pd.read_csv("sales.csv")\n`;

describe("aggregated rendering", () => {
  it("a null group renders the ⬚ gap with a result-gap cell", () => {
    const v: Value = {
      kind: "aggregated",
      by: "region",
      op: "sum",
      perGroup: new Map([
        ["NA", null],
        ["EU", null],
      ]),
    };
    const html = renderResult(v);
    expect(html).toContain("⬚");
    expect(html).toContain("result-gap");
    expect(html).toContain("region");
    expect(html).toContain("NA");
  });

  it("a numeric group renders the real number, no gap", () => {
    const v: Value = {
      kind: "aggregated",
      by: "region",
      op: "sum",
      perGroup: new Map([["NA", 432.07]]),
    };
    const html = renderResult(v);
    expect(html).toContain("432.07");
    expect(html).not.toContain("⬚");
  });

  it("the gap renders a reserved, number-sized slot (not a bare glyph)", () => {
    const html = renderResult({
      kind: "aggregated",
      by: "region",
      op: "sum",
      perGroup: new Map([["NA", null]]),
    });
    expect(html).toContain("result-slot");
    expect(html).toContain("result-num"); // value column right-aligns
  });

  it("echoes the column type in the header once the pick resolves", () => {
    const html = renderResult({
      kind: "aggregated",
      by: "region",
      op: "sum",
      perGroup: new Map([["NA", 432.07]]),
      col: {
        kind: "column",
        elem: { kind: "currency", iso: "USD", nonNegative: true },
        nullable: false,
        nulls: 0,
        cardinality: 4,
        rows: 4,
      },
    });
    expect(html).toContain("Currency[USD]");
  });
});

describe("the gap-fills-with-numbers beat, end to end", () => {
  it("the column-pick hole shows ⬚ gaps", () => {
    const html = render(SETUP + `monthly = df.groupby("region")[].sum()`);
    expect(html).toContain("⬚");
  });

  it("typing the column fills in real numbers", () => {
    const html = render(SETUP + `monthly = df.groupby("region")["amount_usd"].sum()`);
    expect(html).toContain("432.07"); // NA total from the fixture
    expect(html).not.toContain("⬚");
  });
});

describe("other shapes", () => {
  it("a grouped frame renders group sizes", () => {
    const html = render(SETUP + `g = df.groupby("region")`);
    expect(html).toContain("APAC: 4 rows · EU: 4 · NA: 4"); // sorted, as pandas does
    expect(html).toContain("·");
  });

  it("a bare hole / indeterminate renders 'incomplete'", () => {
    expect(renderResult({ kind: "hole", env: { kind: "indet" } })).toContain(
      "incomplete",
    );
    expect(renderResult({ kind: "indet" })).toContain("incomplete");
  });
});

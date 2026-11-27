// drift.test.ts — the schema-diff beat (item E), headless. Proves the swap from
// sales.csv to sales_q4.csv is named (amount_usd became nullable, region lost
// APAC) AND that the .sum() in the standing program flips pass→fail because of
// it — the "what breaks" headline, before any UI.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCSV } from "../core/infer";
import { parse } from "../core/parse";
import type { FrameType } from "../core/schema";
import { diffSchema, diffMarks, attributeFlip } from "../core/drift";
import { renderDrift } from "../ui/drift-banner";

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), "utf8");

const schema = (file: string): FrameType => loadCSV(read(file)).schema;

describe("diffSchema names what changed between datasets", () => {
  const deltas = diffSchema(schema("sales.csv"), schema("sales_q4.csv"));

  it("flags amount_usd becoming nullable, with the before/after null counts", () => {
    const d = deltas.find((x) => x.column === "amount_usd");
    expect(d?.kind).toBe("became-nullable");
    if (d?.kind !== "became-nullable") return;
    expect(d.nullsBefore).toBe(0);
    expect(d.nullsAfter).toBe(3);
  });

  it("flags region losing APAC", () => {
    const d = deltas.find((x) => x.column === "region");
    expect(d?.kind).toBe("domain-shrank");
    if (d?.kind !== "domain-shrank") return;
    expect(d.lost).toEqual(["APAC"]);
  });
});

describe("diffMarks finds the op whose check flips pass→fail on swap", () => {
  const SRC = `df = pd.read_csv("sales.csv")\nmonthly = df.groupby("region")["amount_usd"].sum()`;
  const program = parse(SRC);
  // Mirror main.ts: every filename resolves to the active dataset's schema, so
  // pd.read_csv("sales.csv") reads the swapped data.
  const frames = (file: string) => new Map([["sales.csv", schema(file)]]);
  const flips = diffMarks(program, frames("sales.csv"), frames("sales_q4.csv"));

  it("the .sum() gains a nullable-aggregation warning under q4", () => {
    expect(flips).toHaveLength(1);
    expect(flips[0].node.kind).toBe("call");
    expect(flips[0].gained.some((m) => m.kind === "nullable-aggregation")).toBe(true);
  });

  it("the flipped node sits on line 2", () => {
    const line = SRC.slice(0, flips[0].node.span[0]).split("\n").length;
    expect(line).toBe(2);
  });
});

describe("renderDrift composes one linked cause→effect row", () => {
  const SRC = `df = pd.read_csv("sales.csv")\nmonthly = df.groupby("region")["amount_usd"].sum()`;
  const program = parse(SRC);
  const frames = (file: string) => new Map([["sales.csv", schema(file)]]);
  // Build the flip views exactly as main.ts does (column + op from attributeFlip,
  // the 1-based cell ordinal from the statement the node sits in).
  const flips = diffMarks(program, frames("sales.csv"), frames("sales_q4.csv")).map((f) => ({
    ...attributeFlip(program, f),
    cell: SRC.slice(0, f.node.span[0]).split("\n").length,
    gained: f.gained,
  }));
  const html = renderDrift(diffSchema(schema("sales.csv"), schema("sales_q4.csv")), flips, "sales.csv");

  it("links the type transition, the op in cell 2, and the consequence in one row", () => {
    expect(html).toContain("amount_usd");
    expect(html).toContain("→ nullable");
    expect(html).toContain("cell 2");
    expect(html).toContain(".sum()");
    expect(html).toContain("skip 3 nulls");
  });

  it("notes region lost APAC as context", () => {
    expect(html).toContain("region");
    expect(html).toContain("lost APAC");
  });

  it("names the explicit baseline it diffed against", () => {
    expect(html).toContain("vs sales.csv");
  });

  it("is empty when nothing drifted (baseline vs itself)", () => {
    expect(renderDrift(diffSchema(schema("sales.csv"), schema("sales.csv")), [], "sales.csv")).toBe("");
  });
});

describe("stress: a categorical that GROWS (silent-growth gap)", () => {
  const deltas = diffSchema(schema("sales.csv"), schema("sales_latam.csv"));

  it("catches amount_usd dropping its ≥0 refinement (a negative refund appeared)", () => {
    const d = deltas.find((x) => x.column === "amount_usd");
    expect(d?.kind).toBe("type-changed");
  });

  it.fails("SHOULD report region gaining LATAM — diffSchema currently does not", () => {
    // lostDomain only detects members that vanished; a grown categorical emits no
    // delta even though a groupby now yields a whole new group. Pinned with
    // it.fails so the day a `domain-grew` branch lands, this flips and demands
    // promotion to a real assertion.
    expect(deltas.find((x) => x.column === "region")).toBeDefined();
  });
});

describe("stress: a measure column corrupted to strings", () => {
  const SRC = `df = pd.read_csv("sales.csv")\nrevenue = df.groupby("region")["amount_usd"].sum()`;
  const program = parse(SRC);
  const frames = (file: string) => new Map([["sales.csv", schema(file)]]);
  const deltas = diffSchema(schema("sales.csv"), schema("sales_corrupt.csv"));
  const flips = diffMarks(program, frames("sales.csv"), frames("sales_corrupt.csv"));

  it("catches amount_usd changing type currency → string", () => {
    const d = deltas.find((x) => x.column === "amount_usd");
    expect(d?.kind).toBe("type-changed");
  });

  it("the .sum() flips to a hard expectation-mismatch, not a nullable warning", () => {
    expect(flips.length).toBeGreaterThan(0);
    expect(flips.some((f) => f.gained.some((m) => m.kind === "expectation-mismatch"))).toBe(true);
    expect(flips.every((f) => f.gained.every((m) => m.kind !== "nullable-aggregation"))).toBe(true);
  });

  it("renderDrift links the type collapse to the op and names the consequence", () => {
    const views = flips.map((f) => ({
      ...attributeFlip(program, f),
      cell: SRC.slice(0, f.node.span[0]).split("\n").length,
      gained: f.gained,
    }));
    const html = renderDrift(deltas, views, "sales.csv");
    expect(html).toContain("amount_usd");
    expect(html).toContain("→ string");
    expect(html).toContain(".sum()"); // the op is named, not a bare "now warns"
    expect(html).toContain("concatenate");
    expect(html).toContain("drift-dead"); // a type collapse is a hard break
  });
});

describe("severity: a dropped column referenced in code is a hard break, not a warning", () => {
  const SRC = `df = pd.read_csv("sales.csv")\nblob = df.groupby("region")["customer_email"].sum()`;
  const program = parse(SRC);
  const base = schema("sales.csv");
  // Same schema minus customer_email — the column the code still references.
  const dropped: FrameType = {
    kind: "frame",
    columns: new Map([...base.columns].filter(([name]) => name !== "customer_email")),
  };
  const frames = (s: FrameType) => new Map([["sales.csv", s]]);
  const deltas = diffSchema(base, dropped);
  const flips = diffMarks(program, frames(base), frames(dropped)).map((f) => ({
    ...attributeFlip(program, f),
    cell: SRC.slice(0, f.node.span[0]).split("\n").length,
    gained: f.gained,
  }));

  it("diffSchema reports customer_email removed", () => {
    expect(deltas.find((x) => x.column === "customer_email")?.kind).toBe("removed");
  });

  it("renders a 'dead' row distinct from a type-drift warning", () => {
    const html = renderDrift(deltas, flips, "sales.csv");
    expect(html).toContain("customer_email");
    expect(html).toContain("→ gone");
    expect(html).toContain("dead");
    expect(html).toContain("drift-dead");
  });
});

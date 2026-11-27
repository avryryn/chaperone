// parse.test.ts — Phase C checkpoint. The two-step snippet parses to the
// expected AST, empty slots become holes, and — the point of the whole layer —
// half-typed input parses WITHOUT throwing and yields a hole.

import { describe, expect, it } from "vitest";
import { parse, type Expr } from "../core/parse";

const onlyStmt = (src: string) => {
  const p = parse(src);
  expect(p.stmts).toHaveLength(1);
  return p.stmts[0];
};

describe("the two-step worked example", () => {
  const src = `df = pd.read_csv("sales.csv")
monthly = df.groupby("region")["amount_usd"].sum()`;

  it("statement 1: df = pd.read_csv(\"sales.csv\")", () => {
    const s = parse(src).stmts[0];
    expect(s.name).toBe("df");
    expect(s.rhs).toMatchObject({ kind: "load", file: "sales.csv" });
  });

  it("statement 2 is sum(index(groupby(var df, \"region\"), \"amount_usd\"))", () => {
    const s = parse(src).stmts[1];
    expect(s.name).toBe("monthly");

    expect(s.rhs.kind).toBe("call");
    const sum = s.rhs as Extract<Expr, { kind: "call" }>;
    expect(sum.method).toBe("sum");

    expect(sum.receiver.kind).toBe("index");
    const idx = sum.receiver as Extract<Expr, { kind: "index" }>;
    expect(idx.arg).toMatchObject({ kind: "str", value: "amount_usd" });

    expect(idx.receiver.kind).toBe("call");
    const grp = idx.receiver as Extract<Expr, { kind: "call" }>;
    expect(grp.method).toBe("groupby");
    expect(grp.args[0]).toMatchObject({ kind: "str", value: "region" });
    expect(grp.receiver).toMatchObject({ kind: "var", name: "df" });
  });
});

describe("empty argument slots become holes", () => {
  it("groupby() → one hole arg spanning the empty gap", () => {
    const s = onlyStmt(`monthly = df.groupby()`);
    const grp = s.rhs as Extract<Expr, { kind: "call" }>;
    expect(grp.args).toHaveLength(1);
    expect(grp.args[0].kind).toBe("hole");
    // gap sits between the parens: zero-width, just after "groupby("
    const open = `monthly = df.groupby()`.indexOf("(") + 1;
    expect(grp.args[0].span).toEqual([open, open]);
  });

  it("[] → a hole index arg", () => {
    const s = onlyStmt(`x = df.groupby("region")[]`);
    const idx = s.rhs as Extract<Expr, { kind: "index" }>;
    expect(idx.arg.kind).toBe("hole");
  });

  it("empty RHS (monthly = ) → the rhs itself is a hole", () => {
    const s = onlyStmt(`monthly = `);
    expect(s.rhs.kind).toBe("hole");
  });
});

describe("tolerant parsing — incompleteness never throws", () => {
  const partials = [
    `df.groupby("region")[`, // missing close bracket + arg
    `monthly = df.groupby("region"`, // missing close paren
    `df.`, // dangling method access
    `df.groupby(`, // open paren, nothing after
    `= pd.read_csv(`, // malformed assignment
    ``, // empty
  ];

  for (const src of partials) {
    it(`does not throw on: ${JSON.stringify(src)}`, () => {
      expect(() => parse(src)).not.toThrow();
    });
  }

  it("half-typed index `df.groupby(\"region\")[` yields a hole arg", () => {
    const s = onlyStmt(`df.groupby("region")[`);
    const idx = s.rhs as Extract<Expr, { kind: "index" }>;
    expect(idx.kind).toBe("index");
    expect(idx.arg.kind).toBe("hole");
  });
});

describe("tokens after a complete expression are recorded, not silently dropped", () => {
  it("keeps the span of the skipped tokens", () => {
    const src = `x = df["a"] + df["b"]`;
    const stmt = parse(src).stmts[0];
    expect(stmt.trailing).not.toBeNull();
    expect(src.slice(...stmt.trailing!)).toBe(`+ df["b"]`);
  });
  it("covers characters the lexer skips, such as a lone +", () => {
    const src = `x = df["a"] +`;
    const stmt = parse(src).stmts[0];
    expect(src.slice(...stmt.trailing!)).toBe("+");
  });
  it("is null when the line is fully parsed", () => {
    expect(parse(`x = df["a"]`).stmts[0].trailing).toBeNull();
  });
});

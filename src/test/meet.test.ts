// meet.test.ts — direct unit tests for `meet` / `consistent` (matched.ts), the
// gradual-consistency check whose null result is exactly where a squiggle goes.
// Pins current behavior: meet returns one of its ARGUMENTS (a witness, by
// identity), not a constructed glb, and ignores nullability.

import { describe, expect, it } from "vitest";
import { consistent, meet } from "../core/matched";
import {
  internal,
  synSwitch,
  type ColumnType,
  type ElemType,
  type FrameType,
  type SchemaType,
} from "../core/schema";

const col = (elem: ElemType, nullable = false): ColumnType => ({
  kind: "column",
  elem,
  nullable,
  nulls: nullable ? 1 : 0,
  cardinality: 3,
  rows: 4,
});

const int = col({ kind: "int" });
const usd = col({ kind: "currency", iso: "USD", nonNegative: true });
const str = col({ kind: "string" });
const email = col({ kind: "email" });
const blank = col(internal, true); // all-blank column: no evidence, elem unknown
const numeric: SchemaType = { kind: "numeric-column" };
const frame: FrameType = { kind: "frame", columns: new Map([["amount", usd]]) };
const colName: SchemaType = { kind: "column-name", from: frame };
const hole: SchemaType = { kind: "unknown", prov: "empty-hole" };

const ALL: SchemaType[] = [int, usd, str, email, blank, numeric, frame, colName];
const UNKNOWNS: SchemaType[] = [hole, internal, synSwitch];

describe("unknown is consistent with everything", () => {
  for (const u of UNKNOWNS)
    for (const x of ALL)
      it(`meet(${u.kind}/${(u as { prov: string }).prov}, ${x.kind}) = x, both orders`, () => {
        expect(meet(u, x)).toBe(x);
        expect(meet(x, u)).toBe(x);
      });
});

describe("meet returns a witness (one of its arguments, by identity)", () => {
  const pairs: [SchemaType, SchemaType][] = [];
  for (const a of ALL) for (const b of ALL) pairs.push([a, b]);
  it("every defined result is a or b", () => {
    for (const [a, b] of pairs) {
      const m = meet(a, b);
      if (m !== null) expect(m === a || m === b).toBe(true);
    }
  });
});

describe("numeric-column × column, both orders", () => {
  it("numeric elems meet the expectation, returning the column", () => {
    for (const c of [int, usd, col({ kind: "bool" }), col({ kind: "key", of: { kind: "int" } })]) {
      expect(meet(numeric, c)).toBe(c);
      expect(meet(c, numeric)).toBe(c);
    }
  });

  it("non-numeric elems don't", () => {
    for (const c of [str, email, col({ kind: "date" }), col({ kind: "key", of: { kind: "string" } })]) {
      expect(meet(numeric, c)).toBeNull();
      expect(meet(c, numeric)).toBeNull();
    }
  });

  it("an all-blank column (elem unknown) is consistent with a numeric expectation", () => {
    expect(meet(numeric, blank)).toBe(blank);
    expect(meet(blank, numeric)).toBe(blank);
    expect(consistent(numeric, blank)).toBe(true);
  });
});

describe("column × column", () => {
  it("different element kinds don't meet", () => {
    expect(meet(int, str)).toBeNull();
    expect(meet(usd, int)).toBeNull();
    expect(meet(str, email)).toBeNull();
  });

  it("same elem kind meets, returning the LEFT argument", () => {
    const usd2 = col({ kind: "currency", iso: "EUR", nonNegative: false });
    expect(meet(usd, usd2)).toBe(usd); // refinements (iso) aren't intersected
    expect(meet(usd2, usd)).toBe(usd2);
  });

  it("unknown elem meets any elem, returning the left argument", () => {
    expect(meet(blank, str)).toBe(blank);
    expect(meet(str, blank)).toBe(str);
  });

  it("nullability is ignored", () => {
    const nullableInt = col({ kind: "int" }, true);
    expect(meet(int, nullableInt)).toBe(int);
    expect(meet(nullableInt, int)).toBe(nullableInt);
  });
});

describe("other shapes", () => {
  it("frames and column-names meet their own kind (left wins), not each other", () => {
    const frame2: FrameType = { kind: "frame", columns: new Map() };
    expect(meet(frame, frame2)).toBe(frame);
    expect(meet(colName, { kind: "column-name", from: frame2 })).toBe(colName);
    expect(meet(frame, colName)).toBeNull();
    expect(meet(frame, int)).toBeNull();
    expect(meet(numeric, numeric)).toBe(numeric);
  });
});

describe("consistent is symmetric", () => {
  const xs = [...ALL, ...UNKNOWNS, col({ kind: "int" }, true), col({ kind: "date" })];
  it("consistent(a, b) === consistent(b, a) for every pair", () => {
    for (const a of xs) for (const b of xs) expect(consistent(a, b)).toBe(consistent(b, a));
  });
});

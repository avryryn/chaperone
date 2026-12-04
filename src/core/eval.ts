// eval.ts — the dynamic mirror of statics.ts. Where the statics walk produces a
// `SchemaType` per node (threading the type expectation `ana` + context `ctx`),
// this walk produces a `Value` per node, threading the LIVE DataFrame `scope`.
// Holes don't stop the walk: each yields `{kind:"hole", env}` capturing the live
// data in scope (the closure). That env is a real DataFrame, not Hazel's lexical
// bindings — that's the novelty. Everything is pure (rows → values), so the core
// is headless-testable in eval.test.ts, before any UI.

import type { Expr, Program } from "./parse";
import { isNullCell, type Row } from "./infer";
import type { ColumnType, ElemType, FrameType } from "./schema";
import { isNumericElem } from "./schema";

export type { Row };

export type Value =
  | { kind: "frame"; rows: Row[]; schema: FrameType }
  | { kind: "grouped"; by: string; groups: Map<string, Row[]>; schema: FrameType }
  | { kind: "column"; name: string; cells: string[]; col: ColumnType }
  | {
      kind: "grouped-column";
      by: string;
      name: string;
      perGroup: Map<string, string[]>;
      col: ColumnType;
    }
  // `perGroup` widened to allow strings: a non-numeric .sum() concatenates (the
  // pandas "garbage" we want to SHOW); `null` is the unknown gap, rendered ⬚.
  | {
      kind: "aggregated";
      by: string;
      op: "sum" | "mean";
      perGroup: Map<string, number | string | null>;
      // The aggregated column's type, when known — lets the pane echo the type in
      // the header (`sum · Currency[USD]`), tying value-liveness to type-liveness.
      // Absent while the column-pick is still a hole (the gap state).
      col?: ColumnType;
    }
  | { kind: "hole"; env: Value } // reached a hole; env = live data in scope
  | { kind: "indet" }; // tolerant default (unknown op, not-a-frame, …)

const INDET: Value = { kind: "indet" };

/** Evaluate the program against live rows. Pure. Returns the last statement's
 *  value (what the result pane shows) plus every hole's captured environment. */
export function evalProgram(
  program: Program,
  data: Map<string, { schema: FrameType; rows: Row[] }>,
  // hole id → column name the UI is *previewing* a candidate for. Lets the
  // inspector fill a hole with a hovered column and run the whole pipeline as if
  // it had been typed — the inspector→pane connection, no run. Empty = run as-is.
  fills: Map<number, string> = new Map(),
  // df, monthly, … — mirror of statics' env. Pass one in to chain notebook
  // cells: assignments are added in place for the next cell's run to see.
  env: Map<string, Value> = new Map(),
): { last: Value; holeEnvs: Map<number, Value> } {
  const holeEnvs = new Map<number, Value>();
  let last: Value = INDET;

  /** A column name in argument position: a string literal, or a hole the UI is
   *  previewing a candidate for (so a hovered candidate evaluates like a pick). */
  const resolveName = (node: Expr): string | null =>
    node.kind === "str"
      ? node.value
      : node.kind === "hole" && fills.has(node.id)
        ? fills.get(node.id)!
        : null;

  function go(node: Expr, scope: Value): Value {
    switch (node.kind) {
      case "load": {
        const d = node.file ? data.get(node.file) : undefined;
        return d ? { kind: "frame", rows: d.rows, schema: d.schema } : INDET;
      }
      case "var":
        return env.get(node.name) ?? INDET;
      case "str":
        // A string literal names a column; the parent reads `node.value`.
        return INDET;
      case "hole":
        holeEnvs.set(node.id, scope);
        return { kind: "hole", env: scope };
      case "index":
        return goIndex(node, scope);
      case "call":
        return goCall(node, scope);
    }
  }

  function goIndex(node: Extract<Expr, { kind: "index" }>, scope: Value): Value {
    const recv = go(node.receiver, scope);
    const name = resolveName(node.arg); // str literal, or a hole being previewed
    if (name !== null) {
      if (recv.kind === "grouped") {
        const col = recv.schema.columns.get(name);
        if (!col) return INDET;
        const perGroup = new Map<string, string[]>();
        for (const [k, rows] of recv.groups)
          perGroup.set(k, rows.map((r) => r[name]));
        return { kind: "grouped-column", by: recv.by, name, perGroup, col };
      }
      if (recv.kind === "frame") {
        const col = recv.schema.columns.get(name);
        if (!col) return INDET;
        return { kind: "column", name, cells: recv.rows.map((r) => r[name]), col };
      }
      return INDET;
    }
    if (node.arg.kind === "hole") {
      // The closure: "pick a column; here is the live grouped/frame in scope."
      holeEnvs.set(node.arg.id, recv);
      return { kind: "hole", env: recv };
    }
    go(node.arg, scope);
    return INDET;
  }

  function goCall(node: Extract<Expr, { kind: "call" }>, scope: Value): Value {
    if (node.method === "groupby") {
      const recv = go(node.receiver, scope);
      const key = node.args[0];
      for (const extra of node.args.slice(1)) go(extra, scope);
      if (recv.kind !== "frame") {
        if (key) go(key, scope);
        return INDET;
      }
      const by = key ? resolveName(key) : null; // str literal, or a previewed hole
      if (by !== null) {
        const groups = new Map<string, Row[]>();
        for (const r of recv.rows) {
          const k = r[by] ?? "";
          let g = groups.get(k);
          if (!g) groups.set(k, (g = []));
          g.push(r);
        }
        // pandas sorts group keys by default. ponytail: string order, so numeric
        // keys sort as text ("10" < "9"); compare as numbers if that shows up.
        const sorted = new Map([...groups].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
        return { kind: "grouped", by, groups: sorted, schema: recv.schema };
      }
      if (!key || key.kind === "hole") {
        if (key) holeEnvs.set(key.id, recv);
        return { kind: "hole", env: recv };
      }
      go(key, scope);
      return INDET;
    }

    if (node.method === "sum" || node.method === "mean") {
      const op = node.method;
      const recv = go(node.receiver, scope);
      for (const a of node.args) go(a, scope);
      if (recv.kind === "grouped-column") {
        const perGroup = new Map<string, number | string | null>();
        for (const [k, cells] of recv.perGroup)
          perGroup.set(k, aggregate(cells, recv.col, op));
        return { kind: "aggregated", by: recv.by, op, perGroup, col: recv.col };
      }
      if (recv.kind === "column") {
        const value = aggregate(recv.cells, recv.col, op);
        return {
          kind: "aggregated",
          by: "",
          op,
          perGroup: new Map([["", value]]),
          col: recv.col,
        };
      }
      if (recv.kind === "hole") {
        // Structure-bearing partial: keep the group keys, fill values with the
        // unknown gap (null → ⬚). The pane shows the shape before the pick.
        return holeAggregate(recv.env, op);
      }
      return INDET;
    }

    // Unknown method: still walk children (so their holes get captured).
    go(node.receiver, scope);
    for (const a of node.args) go(a, scope);
    return INDET;
  }

  for (const stmt of program.stmts) {
    last = go(stmt.rhs, INDET);
    if (stmt.name) env.set(stmt.name, last);
  }
  return { last, holeEnvs };
}

/** A `.sum()`/`.mean()` whose receiver is still a hole: borrow the group keys
 *  from the live env so the pane renders one ⬚ row per group. */
function holeAggregate(env: Value, op: "sum" | "mean"): Value {
  const grouped = env.kind === "grouped" || env.kind === "grouped-column";
  const keys = env.kind === "grouped"
    ? [...env.groups.keys()]
    : env.kind === "grouped-column"
      ? [...env.perGroup.keys()]
      : [""];
  const perGroup = new Map<string, number | string | null>(
    keys.map((k) => [k, null]),
  );
  return { kind: "aggregated", by: grouped ? env.by : "", op, perGroup };
}

/** Aggregate one group's cells per the column's element type. Numeric elems sum
 *  (bool → 1/0, null per inference's isNullCell → skipped); a non-numeric .sum() concatenates (garbage we
 *  WANT visible); non-numeric .mean() is undefined → null. */
function aggregate(
  cells: string[],
  col: ColumnType,
  op: "sum" | "mean",
): number | string | null {
  const nonBlank = cells.filter((c) => !isNullCell(c, col.nullOverrides));
  if (!isNumericElem(col.elem)) return op === "sum" ? nonBlank.join("") : null;
  if (nonBlank.length === 0) return null;
  const total = nonBlank.reduce((a, c) => a + toNumber(c, col.elem), 0);
  return op === "sum" ? total : total / nonBlank.length;
}

const toNumber = (v: string, elem: ElemType): number =>
  elem.kind === "bool" ? (v === "true" ? 1 : 0) : Number(v);

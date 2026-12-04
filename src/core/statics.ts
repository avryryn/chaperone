// statics.ts — the tree walk (missing piece (c)), the analog of Hazel's
// `uexp_to_info_map` (Statics.re:191). It threads the live schema as the typing
// context Γ and produces one `InfoExp` per node. The op rules and the
// consistency check are NOT re-derived here — they are reused wholesale from
// matched.ts. The discipline from notes/hazel-statics.md: an error mark is
// emitted exactly when `meet` fails.
//
// Bidirectionality shows up in the `.sum()` case: the downstream numeric
// expectation flows UP the receiver into the `[█]` column-pick, so the hole's
// expectation (and its squiggle) is "a numeric column" — derived purely from
// the live data + the downstream op.

import {
  type SchemaType,
  type FrameType,
  type ColumnType,
  synSwitch,
  internal,
  isNumericElem,
} from "./schema";
import type { InfoMap, Mark } from "./info";
import {
  meet,
  keyScore,
  matchedGroupbyKey,
  matchedColumnSelect,
  matchedAggregation,
} from "./matched";
import type { Program, Expr } from "./parse";

// Two empty frames, told apart by identity. NO_FRAME is the scope at the top of
// a statement, where no DataFrame is in view, so a string that must be a column
// is an error. UNKNOWN_FRAME stands in when a receiver's type is unknown (an
// unknown method, an unbound name), so a pick from it stays silent, as `?` does.
const NO_FRAME: FrameType = { kind: "frame", columns: new Map() };
const UNKNOWN_FRAME: FrameType = { kind: "frame", columns: new Map() };
const NUMERIC: SchemaType = { kind: "numeric-column" };
const columnName = (from: FrameType): SchemaType => ({ kind: "column-name", from });
const asFrame = (t: SchemaType): FrameType | null =>
  t.kind === "frame" ? t : null;

/** Walk a program against the loaded schemas, producing the per-node InfoMap.
 *  `env` holds the variable bindings (df, monthly, …); pass one in to chain
 *  notebook cells — assignments made here are added to it in place, so the next
 *  cell's walk sees this cell's bindings. */
export function buildInfoMap(
  program: Program,
  frames: Map<string, FrameType>,
  env: Map<string, SchemaType> = new Map(),
): InfoMap {
  const info: InfoMap = new Map();

  /** Store a node's info bundle and return its synthesized type. The single
   *  meet-failure → expectation-mismatch rule lives here, so every node obeys
   *  it uniformly (Hazel StaticsBase.re:284). */
  function record(
    node: Expr,
    ana: SchemaType,
    ctx: FrameType,
    syn: SchemaType,
    extraMarks: Mark[] = [],
    dotLabels: string[] = [],
  ): SchemaType {
    const m = meet(ana, syn);
    const marks = [...extraMarks];
    if (m === null) {
      marks.push({ kind: "expectation-mismatch", ana, syn, hint: hintFor(ana, ctx) });
    }
    info.set(node.id, { ctx, ana, synType: syn, ty: m ?? internal, marks, dotLabels });
    return syn;
  }

  const setDotLabels = (node: Expr, labels: string[]) => {
    const e = info.get(node.id);
    if (e) e.dotLabels = labels;
  };

  function go(node: Expr, ana: SchemaType, ctx: FrameType): SchemaType {
    switch (node.kind) {
      case "load": {
        const f = node.file ? frames.get(node.file) : undefined;
        const marks: Mark[] = node.file && !f ? [{ kind: "unknown-file", file: node.file }] : [];
        return record(node, ana, ctx, f ?? internal, marks);
      }
      case "var": {
        const t = env.get(node.name);
        const marks: Mark[] = t ? [] : [{ kind: "unbound-name", name: node.name }];
        return record(node, ana, ctx, t ?? internal, marks);
      }
      case "str": {
        // A string in argument position names a column. Under a column-name
        // expectation it stays a name (no value check); under a column/numeric
        // expectation it resolves to the named column so `meet` can judge it.
        const col = ctx.columns.get(node.value);
        const wantsColumn = ana.kind === "numeric-column" || ana.kind === "column";
        const extraMarks: Mark[] =
          col || ctx === UNKNOWN_FRAME
            ? []
            : ctx === NO_FRAME
              ? wantsColumn ? [{ kind: "no-frame", name: node.value }] : []
              : [{ kind: "free-column", name: node.value }];
        const syn: SchemaType = wantsColumn ? (col ?? internal) : columnName(ctx);
        return record(node, ana, ctx, syn, extraMarks);
      }
      case "hole":
        // No synthesis; the parent's expectation is what renders at the cursor.
        return record(node, ana, ctx, synSwitch);
      case "index":
        return goIndex(node, ana, ctx);
      case "call":
        return goCall(node, ana, ctx);
    }
  }

  function goIndex(
    node: Extract<Expr, { kind: "index" }>,
    ana: SchemaType,
    ctx: FrameType,
  ): SchemaType {
    const recv = go(node.receiver, synSwitch, ctx);
    const frame = asFrame(recv);
    const fctx = frame ?? UNKNOWN_FRAME;

    // Propagate a downstream column constraint (e.g. numeric, from .sum()) into
    // the column-pick; otherwise the pick just expects a column name.
    const wantsColumn = ana.kind === "numeric-column" || ana.kind === "column";
    const argAna = wantsColumn ? ana : columnName(fctx);
    go(node.arg, argAna, fctx);
    if (node.arg.kind === "hole") {
      setDotLabels(node.arg, frame ? rankForArg(argAna, frame) : []);
    }

    const name = node.arg.kind === "str" ? node.arg.value : undefined;
    const syn = matchedColumnSelect(recv, name).output;
    // Record the index itself neutrally — the column-pick (arg) owns any
    // diagnostic, so we don't double-mark the same mistake.
    const marks: Mark[] = frame ? [] : recv.kind === "unknown" ? [] : [{ kind: "not-a-frame" }];
    return record(node, synSwitch, ctx, syn, marks);
  }

  function goCall(
    node: Extract<Expr, { kind: "call" }>,
    ana: SchemaType,
    ctx: FrameType,
  ): SchemaType {
    if (node.method === "groupby") {
      const recv = go(node.receiver, synSwitch, ctx);
      const { output, ranked } = matchedGroupbyKey(recv);
      const frame = asFrame(recv);
      const fctx = frame ?? UNKNOWN_FRAME;
      const key = node.args[0];
      if (key) {
        go(key, frame ? columnName(fctx) : synSwitch, fctx);
        if (key.kind === "hole") setDotLabels(key, ranked);
      }
      for (const extra of node.args.slice(1)) go(extra, synSwitch, ctx);
      const marks: Mark[] =
        frame || recv.kind === "unknown" ? [] : [{ kind: "not-a-frame" }];
      // The inspector's "⚠ high cardinality" judgment, kept after the pick is
      // typed: grouping by a near-unique column warns, and the warning can flip
      // on a data swap exactly like the nullable one.
      if (key?.kind === "str" && frame) {
        const col = frame.columns.get(key.value);
        if (col && keyScore(col) < 0) {
          marks.push({
            kind: "high-cardinality-key",
            column: key.value,
            cardinality: col.cardinality,
            rows: col.rows,
          });
        }
      }
      return record(node, ana, ctx, output, marks);
    }

    if (node.method === "sum" || node.method === "mean") {
      // Push the numeric expectation onto the receiver — an index defers it to
      // its column-pick, a bare column checks itself.
      const recv = go(node.receiver, NUMERIC, ctx);
      const { output } = matchedAggregation(recv);
      const marks: Mark[] = [];
      if (recv.kind === "column" && recv.nullable) {
        marks.push({
          kind: "nullable-aggregation",
          column: selectedName(node.receiver),
          nulls: recv.nulls,
        });
      }
      for (const a of node.args) go(a, synSwitch, ctx); // the empty `()` hole
      return record(node, ana, ctx, output, marks);
    }

    // Unknown method: still walk children so they get info, synthesize nothing.
    go(node.receiver, synSwitch, ctx);
    for (const a of node.args) go(a, synSwitch, ctx);
    return record(node, ana, ctx, internal);
  }

  /** Rank candidate column names for a hole: when the pick must be numeric
   *  (feeds .sum), numeric columns first, measures (currency, float, int) ahead
   *  of keys and flags, so an ID column is never the top suggestion. */
  function rankForArg(argAna: SchemaType, frame: FrameType): string[] {
    if (argAna.kind === "numeric-column") {
      const score = (c: ColumnType) => (isNumericElem(c.elem) ? 1 + measureScore(c) : 0);
      return [...frame.columns.entries()]
        .sort((a, b) => score(b[1]) - score(a[1]))
        .map(([name]) => name);
    }
    return [...frame.columns.keys()];
  }

  /** "did you mean amount_usd?" — the most measure-like numeric column. A real
   *  measure (currency/float) beats an identifier key or a boolean flag. */
  function hintFor(ana: SchemaType, ctx: FrameType): string | undefined {
    if (ana.kind !== "numeric-column") return undefined;
    let best: { name: string; score: number } | undefined;
    for (const [name, col] of ctx.columns) {
      if (!isNumericElem(col.elem)) continue;
      const score = measureScore(col);
      if (!best || score > best.score) best = { name, score };
    }
    return best ? `did you mean ${best.name}?` : undefined;
  }

  // process statements in order so later lines see earlier bindings
  for (const stmt of program.stmts) {
    const syn = go(stmt.rhs, synSwitch, NO_FRAME);
    if (stmt.name) env.set(stmt.name, syn);
  }
  return info;
}

/** How "measure-like" a numeric column is, for suggestion ranking. Currency and
 *  free floats are the things you actually sum; identifier keys and flags aren't. */
function measureScore(col: ColumnType): number {
  switch (col.elem.kind) {
    case "currency":
      return 3;
    case "float":
      return 2;
    case "int":
      return 1;
    default:
      return 0; // key, bool, …
  }
}

/** Best-effort name of the column a `.sum()` is aggregating (for the warning). */
function selectedName(receiver: Expr): string | null {
  if (receiver.kind === "index" && receiver.arg.kind === "str") {
    return receiver.arg.value;
  }
  return null;
}

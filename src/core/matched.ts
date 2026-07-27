// matched.ts — consistency (`meet`) + the matched-elimination rules.
//
// `meet` is the operationalization of gradual type consistency `~`: Some => the
// two types are consistent (and you get their glb); None => squiggle. This mirrors
// StaticsBase.re:284/351 where the error mark is emitted exactly on meet-failure.
//
// The matched-* functions are the per-pandas-op rules — Chaperone's analog of
// MatchedTyp.re's `arrow`/`prod`/`list`. Each is tiny and tolerant: it returns
// the hole's expected type + the op's output schema.

import {
  type SchemaType,
  type ColumnType,
  type ElemType,
  isUnknown,
  isNumericElem,
  internal,
} from "./schema";

// ---------------------------------------------------------------------------
// Consistency / meet
// ---------------------------------------------------------------------------

/** Consistency check, biased toward the expectation: `null` => inconsistent
 *  (squiggle), otherwise a witness type. NOT a true lattice glb — two frames
 *  are never merged and elem refinements aren't intersected — but it plays
 *  meet's role from Hazel's StaticsBase: the error mark is emitted exactly when
 *  this returns null. A column whose elem is unknown (no evidence, e.g. all
 *  blanks) is gradually consistent with a numeric expectation. */
export function meet(a: SchemaType, b: SchemaType): SchemaType | null {
  if (isUnknown(a)) return b; // ? ~ anything
  if (isUnknown(b)) return a;
  if (a.kind === "numeric-column" && b.kind === "column")
    return isNumericElem(b.elem) || isUnknown(b.elem) ? b : null;
  if (b.kind === "numeric-column" && a.kind === "column")
    return isNumericElem(a.elem) || isUnknown(a.elem) ? a : null;
  if (a.kind === "column" && b.kind === "column")
    return meetElem(a.elem, b.elem) ? a : null;
  if (a.kind === "column-name" && b.kind === "column-name") return a;
  if (a.kind === "frame" && b.kind === "frame") return a;
  return a.kind === b.kind ? a : null;
}

function meetElem(a: ElemType, b: ElemType): boolean {
  if (isUnknown(a) || isUnknown(b)) return true;
  return a.kind === b.kind;
}

export const consistent = (a: SchemaType, b: SchemaType): boolean =>
  meet(a, b) !== null;

// ---------------------------------------------------------------------------
// Matched-elimination rules (one per pandas op)
// ---------------------------------------------------------------------------

/** `.sum()` / `.mean()` — the hole must be a numeric column. Tolerant: falls back
 *  to `internal` rather than throwing on a malformed receiver. */
export function matchedAggregation(receiver: SchemaType): {
  expected: SchemaType;
  output: SchemaType;
} {
  const expected = { kind: "numeric-column" } as const;
  return {
    expected,
    output: receiver.kind === "column" ? receiver : internal,
  };
}

/** `df.groupby(<hole>)` — the hole expects a column NAME from the frame, ranked so
 *  categoricals/dates (good keys) sort above unique keys (bad keys). Returns the
 *  expected type, the output frame, and the ranked completion list (dotLabels). */
export function matchedGroupbyKey(frame: SchemaType): {
  expected: SchemaType;
  output: SchemaType;
  ranked: string[];
} {
  if (frame.kind !== "frame")
    return { expected: internal, output: internal, ranked: [] };
  const ranked = [...frame.columns.entries()]
    .sort(([, a], [, b]) => keyScore(b) - keyScore(a))
    .map(([name]) => name);
  return { expected: { kind: "column-name", from: frame }, output: frame, ranked };
}

/** Higher = better groupby key. Cardinality is judged BEFORE the elem kind: an
 *  all-distinct date is as useless a key as a unique id (one group per row),
 *  whatever its type says — the verdict must never contradict the "N of M
 *  distinct" evidence shown beside it. */
export function keyScore(c: ColumnType): number {
  const ratio = c.rows ? c.cardinality / c.rows : 1;
  if (c.elem.kind === "key" || ratio > 0.9) return -1; // high cardinality ⚠
  if (c.elem.kind === "categorical") return 3;
  if (c.elem.kind === "date") return 2;
  return ratio < 0.2 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Display annotations — one source of truth for the ◀/⚠/✓/✗ marks, shared by
// the cursor inspector and the ranked completion `detail`.
// ---------------------------------------------------------------------------

export type KeyAnnotation = {
  rank: "good" | "warn" | "none";
  label: string;
  evidence: string;
};

/** How a column reads as a groupby key (drives the "◀ good key" / "⚠" marks).
 *  `evidence` is the cardinality count that backs the verdict ("3 of 12
 *  distinct") — the stats already on ColumnType, surfaced so the judgment is
 *  visibly data-sound rather than a bare heuristic label. */
export function keyAnnotation(c: ColumnType): KeyAnnotation {
  const s = keyScore(c);
  const evidence = `${c.cardinality} of ${c.rows} distinct`;
  if (s >= 2) return { rank: "good", label: "good key", evidence };
  if (s < 0) return { rank: "warn", label: "high cardinality", evidence };
  return { rank: "none", label: "", evidence };
}

export type SumAnnotation = { ok: boolean; note: string; evidence: string };

/** Whether a column is summable (drives the "✓ / ✗ not summable" marks).
 *  `evidence` is the null tally .sum() would skip ("skips 3 nulls"). */
export function sumAnnotation(c: ColumnType): SumAnnotation {
  if (!isNumericElem(c.elem)) return { ok: false, note: "not summable", evidence: "" };
  const evidence = c.nullable ? `skips ${c.nulls} null${c.nulls === 1 ? "" : "s"}` : "";
  if (c.elem.kind === "bool") return { ok: true, note: "sums as count", evidence };
  return { ok: true, note: "", evidence };
}

/** `df[<hole>]` — column selection. Expects a column name; output is that column. */
export function matchedColumnSelect(frame: SchemaType, name?: string): {
  expected: SchemaType;
  output: SchemaType;
} {
  if (frame.kind !== "frame") return { expected: internal, output: internal };
  const col = name ? frame.columns.get(name) : undefined;
  return {
    expected: { kind: "column-name", from: frame },
    output: col ?? internal,
  };
}

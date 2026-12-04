// info.ts — the per-node static-info bundle. Direct port of Hazel's `Info.exp`
// (src/language/statics/Info.re:35). The tree walk produces one of these per AST
// node, keyed by node id; the editor looks up the node under the cursor and reads
// these fields to render the inspector / squiggle / completions.

import type { SchemaType, FrameType } from "./schema";

/** A static-analysis mark attached to a node. Errors render as red squiggles;
 *  `nullable-aggregation` is a Warning (the live data-swap beat: aggregating a
 *  column that became nullable). */
export type Mark =
  | { kind: "expectation-mismatch"; ana: SchemaType; syn: SchemaType; hint?: string }
  | { kind: "free-column"; name: string }
  | { kind: "unbound-name"; name: string }
  // A string where a column is expected, with no DataFrame in scope to pick it
  // from, as in `"amount_usd".sum()`.
  | { kind: "no-frame"; name: string }
  | { kind: "unknown-file"; file: string }
  | { kind: "not-a-frame" }
  | { kind: "nullable-aggregation"; column: string | null; nulls: number }
  // Grouping by a near-unique column (one group per row). A Warning, so the
  // inspector's pre-pick "⚠ high cardinality" survives being typed — and can
  // flip on a data swap when a column's cardinality drifts.
  | { kind: "high-cardinality-key"; column: string; cardinality: number; rows: number };

/** Mirrors Info.exp. One per expression node. */
export interface InfoExp {
  /** Typing context Γ — the schema flowing INTO this node. Hazel: `ctx`. */
  ctx: FrameType;
  /** Parental type expectation (analysis). `synSwitch` means "no expectation".
   *  This single field replaces Hazel's collapsed Syn/Ana mode (StaticsBase.re:279). */
  ana: SchemaType;
  /** Synthesized type of this sub-expression (forward / bottom-up). Hazel: `elab_syn_ty`. */
  synType: SchemaType;
  /** Type after hole-fixing: meet(ana, synType) or a fallback. Hazel: `ty`. */
  ty: SchemaType;
  /** Errors → squiggles. Hazel: `marks`. */
  marks: Mark[];
  /** Column names available in dot/[]-access position, RANKED by fit. Hazel: `dot_labels`. */
  dotLabels: string[];
}

export type InfoMap = Map<number, InfoExp>; // node id → info. Hazel: Id.Map.t(Info.t)

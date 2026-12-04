// drift.ts — the schema-diff "what breaks" beat. A data swap leaves the code
// untouched but moves the upstream schema; this module names that movement and,
// crucially, finds the op whose static check FLIPS pass→fail because of it.
// Two pure pieces: `diffSchema` (schema A vs B) and `diffMarks` (which node
// gains a mark when the same program is re-checked against B). Headless — the
// banner HTML lives in ui/drift-banner.ts.

import type { FrameType, ElemType, SchemaType } from "./schema";
import type { Program, Expr } from "./parse";
import { exprNodes } from "./parse";
import type { Mark } from "./info";
import { buildInfoMap } from "./statics";

/** A single schema change for one column, between baseline and active data. */
export type ColumnDelta =
  | { column: string; kind: "became-nullable"; elem: ElemType; nullsBefore: number; nullsAfter: number }
  | { column: string; kind: "domain-shrank"; lost: string[]; before: ElemType; after: ElemType }
  | { column: string; kind: "type-changed"; before: ElemType; after: ElemType }
  | { column: string; kind: "added" }
  | { column: string; kind: "removed"; before: ElemType };

/** A node whose marks under the active schema include ones it lacked under the
 *  baseline — i.e. an op whose check newly warns/errors after the swap. */
export interface MarkFlip {
  node: Expr;
  gained: Mark[];
}

/** The element type changed shape (kind, or a currency's iso / sign refinement).
 *  A categorical losing domain members is NOT a type change — that's its own
 *  `domain-shrank` delta, which carries the lost values. */
function typeChanged(b: ElemType, a: ElemType): boolean {
  if (b.kind !== a.kind) return true;
  if (b.kind === "currency" && a.kind === "currency")
    return b.iso !== a.iso || b.nonNegative !== a.nonNegative;
  return false;
}

/** Categorical domain members present before but gone after (e.g. ["APAC"]). */
function lostDomain(b: ElemType, a: ElemType): string[] {
  if (b.kind !== "categorical" || a.kind !== "categorical") return [];
  const after = new Set(a.domain);
  return b.domain.filter((v) => !after.has(v));
}

/** Diff two frame schemas into the per-column changes that matter for the beat.
 *  At most one delta per column, in priority order (a harder change wins). */
export function diffSchema(before: FrameType, after: FrameType): ColumnDelta[] {
  const deltas: ColumnDelta[] = [];
  for (const [name, b] of before.columns) {
    const a = after.columns.get(name);
    if (!a) {
      deltas.push({ column: name, kind: "removed", before: b.elem });
    } else if (typeChanged(b.elem, a.elem)) {
      deltas.push({ column: name, kind: "type-changed", before: b.elem, after: a.elem });
    } else if (!b.nullable && a.nullable) {
      deltas.push({
        column: name,
        kind: "became-nullable",
        elem: a.elem,
        nullsBefore: b.nulls,
        nullsAfter: a.nulls,
      });
    } else {
      const lost = lostDomain(b.elem, a.elem);
      if (lost.length)
        deltas.push({ column: name, kind: "domain-shrank", lost, before: b.elem, after: a.elem });
    }
  }
  for (const name of after.columns.keys())
    if (!before.columns.has(name)) deltas.push({ column: name, kind: "added" });
  return deltas;
}

/** Identity of a mark for set membership — kind plus its discriminating field,
 *  so "amount_usd is nullable" and "region is nullable" are distinct. */
function markKey(m: Mark): string {
  switch (m.kind) {
    case "nullable-aggregation":
      return `nullable-aggregation:${m.column}`;
    case "free-column":
      return `free-column:${m.name}`;
    case "unbound-name":
      return `unbound-name:${m.name}`;
    case "no-frame":
      return `no-frame:${m.name}`;
    case "unknown-file":
      return `unknown-file:${m.file}`;
    case "high-cardinality-key":
      return `high-cardinality-key:${m.column}`;
    default:
      return m.kind;
  }
}

/** Re-check the SAME program against both schemas and return the nodes that gain
 *  a mark under `after`. main.ts maps every filename to the baseline schema on
 *  the `before` side, so the cells are re-checked as if they still read it.
 *  The optional envs let a notebook diff one cell at a time while variable
 *  bindings from earlier cells stay in scope on both sides. */
export function diffMarks(
  program: Program,
  before: Map<string, FrameType>,
  after: Map<string, FrameType>,
  envBefore: Map<string, SchemaType> = new Map(),
  envAfter: Map<string, SchemaType> = new Map(),
): MarkFlip[] {
  const infoBefore = buildInfoMap(program, before, envBefore);
  const infoAfter = buildInfoMap(program, after, envAfter);
  const flips: MarkFlip[] = [];
  for (const node of exprNodes(program)) {
    const had = new Set((infoBefore.get(node.id)?.marks ?? []).map(markKey));
    const gained = (infoAfter.get(node.id)?.marks ?? []).filter((m) => !had.has(markKey(m)));
    if (gained.length) flips.push({ node, gained });
  }
  return flips;
}

// --- attribution: tie a flipped node to its column + op ----------------------

/** A flip enriched for the banner: the drifted column it concerns, the cell + op
 *  of the statement that broke, and the marks that prove it. `cell` (1-based) is
 *  resolved by the caller (it owns the notebook); the rest is pure. */
export interface FlipView {
  column: string | null;
  cell: number;
  method: string;
  gained: Mark[];
}

/** Which column a flip is about, plus the op of the statement it sits in — so a
 *  row can read "amount_usd … → line 7 .sum()". The column comes from the gained
 *  mark (nullable/free-column carry it) or, for an expectation-mismatch, from the
 *  offending column-name node itself. */
export function attributeFlip(
  program: Program,
  flip: MarkFlip,
): { column: string | null; method: string } {
  let column: string | null = null;
  for (const m of flip.gained) {
    if (m.kind === "nullable-aggregation") column = m.column;
    else if (m.kind === "free-column") column = m.name;
    else if (m.kind === "high-cardinality-key") column = m.column;
  }
  if (column === null && flip.node.kind === "str") column = flip.node.value;

  const stmt = program.stmts.find(
    (s) => s.span[0] <= flip.node.span[0] && flip.node.span[1] <= s.span[1],
  );
  const method = stmt && stmt.rhs.kind === "call" ? stmt.rhs.method : "";
  return { column, method };
}

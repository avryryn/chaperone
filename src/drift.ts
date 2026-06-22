// drift.ts — the schema-diff "what breaks" beat (item E). A data swap leaves the
// code untouched but moves the upstream schema; this module names that movement
// and, crucially, finds the op whose static check FLIPS pass→fail because of it.
// Two pure pieces: `diffSchema` (schema A vs B) and `diffMarks` (which node gains
// a mark when the same program is re-checked against B). Headless — no Monaco;
// the caller maps a flipped node's span to a line for the banner.

import type { FrameType, ElemType } from "./schema";
import type { Program, Expr } from "./parse";
import { exprNodes } from "./parse";
import type { Mark } from "./info";
import { buildInfoMap } from "./statics";
import { elemLabel } from "./format";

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
    default:
      return m.kind;
  }
}

/** Re-check the SAME program against both schemas and return the nodes that gain
 *  a mark under `after`. The data swap maps every filename to the active dataset
 *  (mirroring main.ts), so `load("sales.csv")` resolves to the swapped schema. */
export function diffMarks(
  program: Program,
  before: Map<string, FrameType>,
  after: Map<string, FrameType>,
): MarkFlip[] {
  const infoBefore = buildInfoMap(program, before);
  const infoAfter = buildInfoMap(program, after);
  const flips: MarkFlip[] = [];
  for (const node of exprNodes(program)) {
    const had = new Set((infoBefore.get(node.id)?.marks ?? []).map(markKey));
    const gained = (infoAfter.get(node.id)?.marks ?? []).filter((m) => !had.has(markKey(m)));
    if (gained.length) flips.push({ node, gained });
  }
  return flips;
}

// --- attribution: tie a flipped node to its column + op ----------------------

/** A flip enriched for the banner: the drifted column it concerns, the line + op
 *  of the statement that broke, and the marks that prove it. `line` is resolved
 *  by the caller (it has the editor model); the rest is pure. */
export interface FlipView {
  column: string | null;
  line: number;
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
  }
  if (column === null && flip.node.kind === "str") column = flip.node.value;

  const stmt = program.stmts.find(
    (s) => s.span[0] <= flip.node.span[0] && flip.node.span[1] <= s.span[1],
  );
  const method = stmt && stmt.rhs.kind === "call" ? stmt.rhs.method : "";
  return { column, method };
}

// --- banner rendering --------------------------------------------------------

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** The cause side of a linked row — the type transition that drifted, as
 *  "before → after" (or "… → nullable" / "… → gone"). */
function deltaTransition(d: ColumnDelta): string {
  switch (d.kind) {
    case "became-nullable":
      return `${esc(elemLabel(d.elem))} → nullable`;
    case "type-changed":
    case "domain-shrank":
      return `${esc(elemLabel(d.before))} → ${esc(elemLabel(d.after))}`;
    case "removed":
      return `${esc(elemLabel(d.before))} → gone`;
    case "added":
      return "new column";
  }
}

/** The effect side: WHAT the broken ops now do, read off the gained marks, with
 *  the severity that colours the row. A vanished column is a hard error (line
 *  dead); a numeric op on a now-non-numeric column concatenates instead of
 *  summing; a nullable column is silently skipped. Severities differ because the
 *  failures differ — that's the distinction the review asked for. */
function effect(flips: FlipView[]): { severity: "dead" | "warn"; verb: string } {
  const marks = flips.flatMap((f) => f.gained);
  if (marks.some((m) => m.kind === "free-column"))
    return { severity: "dead", verb: "dead — column gone" };
  if (marks.some((m) => m.kind === "expectation-mismatch"))
    return { severity: "dead", verb: "now concatenate strings, not a number" };
  const nul = marks.find((m) => m.kind === "nullable-aggregation");
  if (nul && nul.kind === "nullable-aggregation")
    return { severity: "warn", verb: `now skip ${nul.nulls} null${nul.nulls === 1 ? "" : "s"}` };
  return { severity: "warn", verb: "now warn" };
}

/** One linked statement: cause (the column's type transition) ∴ blast radius
 *  (each broken line + op) + consequence. The single arrow the reader shouldn't
 *  have to draw themselves. */
function brokenRow(column: string, delta: ColumnDelta | undefined, flips: FlipView[]): string {
  const { severity, verb } = effect(flips);
  const cause = delta ? `${deltaTransition(delta)} ∴ ` : "";
  const where = flips
    .map((f) => `line ${f.line}${f.method ? ` <code>.${esc(f.method)}()</code>` : ""}`)
    .join(", ");
  return `<div class="drift-line drift-${severity}"><code>${esc(column)}</code>: ${cause}${where} ${verb}</div>`;
}

/** A drifted column that broke nothing in this program — shown as context
 *  ("region lost APAC"), not as a break. */
function deltaPhrase(d: ColumnDelta): string {
  const col = `<code>${esc(d.column)}</code>`;
  switch (d.kind) {
    case "became-nullable":
      return `${col} was ${esc(elemLabel(d.elem))}, now nullable`;
    case "domain-shrank":
      return `${col} lost ${esc(d.lost.join(", "))}`;
    case "type-changed":
      return `${col} was ${esc(elemLabel(d.before))}, now ${esc(elemLabel(d.after))}`;
    case "added":
      return `${col} added`;
    case "removed":
      return `${col} removed`;
  }
}

/** The drift banner's inner HTML, or "" when nothing drifted. Each drifted column
 *  that broke an op gets ONE linked cause→blast-radius row; columns that drifted
 *  without breaking anything are listed as context. The title names the EXPLICIT
 *  baseline the diff is against, so every "→" claim is sourced, not implied. */
export function renderDrift(
  deltas: ColumnDelta[],
  flips: FlipView[],
  baseline: string,
): string {
  const deltaBy = new Map(deltas.map((d) => [d.column, d]));
  const flipsBy = new Map<string, FlipView[]>();
  for (const f of flips) {
    if (f.column === null) continue;
    const list = flipsBy.get(f.column) ?? [];
    list.push(f);
    flipsBy.set(f.column, list);
  }

  const broken = [...flipsBy].map(([col, fs]) => brokenRow(col, deltaBy.get(col), fs));
  const context = deltas
    .filter((d) => !flipsBy.has(d.column))
    .map((d) => `<div class="drift-line drift-context">${deltaPhrase(d)}</div>`);

  const rows = [...broken, ...context];
  if (rows.length === 0) return "";
  return `<div class="drift-title">schema drift vs ${esc(baseline)}</div>${rows.join("")}`;
}

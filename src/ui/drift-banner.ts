// drift-banner.ts — renders the "what breaks" banner from core/drift's pure
// diff output. Pure (deltas + flips → HTML string), mirroring result.ts, so it
// stays unit-testable without the DOM. Each drifted column that broke an op
// gets ONE linked cause→blast-radius row; columns that drifted without breaking
// anything are listed as context.

import type { ColumnDelta, FlipView } from "../core/drift";
import { elemLabel } from "../core/format";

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
 *  the severity that colours the row. A vanished column is a hard error (cell
 *  dead); a numeric op on a now-non-numeric column concatenates instead of
 *  summing; a nullable column is silently skipped. Severities differ because the
 *  failures differ. */
function effect(flips: FlipView[]): { severity: "dead" | "warn"; verb: string } {
  const marks = flips.flatMap((f) => f.gained);
  if (marks.some((m) => m.kind === "free-column"))
    return { severity: "dead", verb: "dead — column gone" };
  if (marks.some((m) => m.kind === "expectation-mismatch"))
    return {
      severity: "dead",
      // Only .sum() concatenates strings; any other aggregation just fails.
      verb: flips.every((f) => f.method === "sum")
        ? "now concatenates strings, not a number"
        : "now aggregate a non-numeric column",
    };
  const nul = marks.find((m) => m.kind === "nullable-aggregation");
  if (nul && nul.kind === "nullable-aggregation")
    return { severity: "warn", verb: `now skip ${nul.nulls} null${nul.nulls === 1 ? "" : "s"}` };
  if (marks.some((m) => m.kind === "high-cardinality-key"))
    return { severity: "warn", verb: "now group nearly one row per group" };
  return { severity: "warn", verb: "now warn" };
}

/** One linked statement: cause (the column's type transition) ∴ blast radius
 *  (each broken cell + op) + consequence. The single arrow the reader shouldn't
 *  have to draw themselves. */
function brokenRow(column: string, delta: ColumnDelta | undefined, flips: FlipView[]): string {
  const { severity, verb } = effect(flips);
  const cause = delta ? `${deltaTransition(delta)} ∴ ` : "";
  const where = flips
    .map((f) => `cell ${f.cell}${f.method ? ` <code>.${esc(f.method)}()</code>` : ""}`)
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

/** The drift banner's inner HTML, or "" when nothing drifted. The title names
 *  the EXPLICIT baseline the diff is against, so every "→" claim is sourced,
 *  not implied. */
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

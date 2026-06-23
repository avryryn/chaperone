// derivation.ts — renders a column's type Derivation as the "how?" panel: the
// detector cascade (rejections, the winner, the rungs not reached) plus the
// nullability/cardinality facts. Pure (Derivation → string), mirroring
// preview.ts/result.ts, so it's unit-testable without the DOM.
//
// Each interactive row carries `data-col` + `data-highlight` (original row
// indices) so the host can glow the exact sample cells that justify or break the
// rule on hover — the link from the abstract judgment to the concrete data.

import type { Derivation, DetectorAttempt } from "./infer";

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const GLYPH = { winner: "✓", rejected: "✗", "not-reached": "·" } as const;

export function renderDerivation(d: Derivation): string {
  const reached = d.attempts.filter((a) => a.verdict !== "not-reached");
  const skipped = d.attempts
    .filter((a) => a.verdict === "not-reached")
    .map((a) => a.name);

  const steps = reached.map((a) => stepRow(d.column, a)).join("");
  const skippedRow = skipped.length
    ? `<div class="deriv-skip">${esc(skipped.join(" · "))} — not reached</div>`
    : "";

  return (
    `<div class="deriv">` +
    `<div class="deriv-head">how <code>${esc(d.column)}</code> was typed</div>` +
    steps +
    skippedRow +
    factRows(d) +
    `</div>`
  );
}

/** One hoverable cascade rung: glyph · detector name · evidence-or-reason. */
function stepRow(col: string, a: DetectorAttempt): string {
  return (
    `<div class="deriv-step deriv-${a.verdict}" data-col="${esc(col)}"` +
    ` data-highlight="${a.highlight.join(",")}" data-culprit="${a.culprit}">` +
    `<span class="deriv-glyph">${GLYPH[a.verdict]}</span>` +
    `<span class="deriv-name">${esc(a.name)}</span>` +
    `<span class="deriv-detail">${esc(a.detail)}</span>` +
    `</div>`
  );
}

/** The stat facts: nullable (hover → blanks glow) and cardinality (informational). */
function factRows(d: Derivation): string {
  const rows: string[] = [];
  if (d.nulls.length) {
    rows.push(
      fact(d.column, d.nulls, "∅", "nullable", `${d.nulls.length} blank cell${d.nulls.length === 1 ? "" : "s"}`),
    );
  }
  rows.push(fact(d.column, [], "#", "cardinality", `${d.cardinality} distinct of ${d.rows}`));
  return `<div class="deriv-facts">${rows.join("")}</div>`;
}

const fact = (col: string, highlight: number[], glyph: string, name: string, detail: string) =>
  `<div class="deriv-fact" data-col="${esc(col)}" data-highlight="${highlight.join(",")}" data-culprit="false">` +
  `<span class="deriv-glyph">${glyph}</span>` +
  `<span class="deriv-name">${esc(name)}</span>` +
  `<span class="deriv-detail">${esc(detail)}</span>` +
  `</div>`;

// preview.ts — renders an uploaded/selected dataset as the Dataset tab's HTML:
// the inferred type for every column with the data-derived evidence behind it,
// plus a sample of the actual rows. Pure (FrameType + Row[] → string), mirroring
// result.ts/inspector.ts, so it's unit-testable without the DOM. This is the
// seed's "column | inferred type | why" table (notes/live-schema-holes.md),
// generalized from the demo fixtures to whatever the user brings.

import type { Derivation, Row } from "./infer";
import type { ColumnType, FrameType } from "./schema";
import { columnLabel } from "./format";
import { renderDerivation } from "./derivation";

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const SAMPLE_ROWS = 10;

/** The "why" behind a column's inferred type: the data-derived stats already on
 *  ColumnType, surfaced so the judgment reads as sound rather than a bare label
 *  (the visible-stats goal in notes/iteration-3-plan.md). */
function evidence(c: ColumnType): string {
  const distinct = `${c.cardinality} of ${c.rows} distinct`;
  const nulls = c.nullable ? ` · ${c.nulls} null${c.nulls === 1 ? "" : "s"}` : "";
  return distinct + nulls;
}

/** A dataset preview = the per-column type table + a sample of the raw rows. When
 *  a column is `expanded`, its derivation ("how?") panel unfolds inline under it. */
export function renderDatasetPreview(
  schema: FrameType,
  rows: Row[],
  expanded?: { col: string; derivation: Derivation },
): string {
  return schemaTable(schema, expanded) + sampleTable(schema, rows);
}

function schemaTable(
  schema: FrameType,
  expanded?: { col: string; derivation: Derivation },
): string {
  const head = `<tr><th>column</th><th>inferred type</th><th>why</th></tr>`;
  const body = [...schema.columns]
    .map(([name, col]) => {
      const open = expanded?.col === name;
      const row =
        `<tr class="prev-row${open ? " prev-open" : ""}"><td>${esc(name)}</td>` +
        `<td class="prev-type" data-col="${esc(name)}" role="button" tabindex="0">` +
        `<span class="prev-arrow">${open ? "▾" : "▸"}</span> ${esc(columnLabel(col))}</td>` +
        `<td class="prev-why">${esc(evidence(col))}</td></tr>`;
      const detail = open
        ? `<tr class="deriv-row"><td colspan="3">${renderDerivation(expanded!.derivation)}</td></tr>`
        : "";
      return row + detail;
    })
    .join("");
  return `<table class="prev-table">${head}${body}</table>`;
}

function sampleTable(schema: FrameType, rows: Row[]): string {
  const names = [...schema.columns.keys()];
  const head = `<tr>${names.map((n) => `<th data-col="${esc(n)}">${esc(n)}</th>`).join("")}</tr>`;
  const body = rows
    .slice(0, SAMPLE_ROWS)
    .map(
      (r, i) =>
        `<tr>${names
          .map((n) => `<td data-col="${esc(n)}" data-row="${i}">${esc(r[n] ?? "")}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  const more =
    rows.length > SAMPLE_ROWS
      ? `<div class="result-more">… ${rows.length - SAMPLE_ROWS} more rows</div>`
      : "";
  return (
    `<div class="prev-sample-title">sample rows</div>` +
    `<table class="result-table prev-sample">${head}${body}</table>${more}`
  );
}

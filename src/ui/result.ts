// result.ts — renders an eval Value as the live result pane's HTML. Pure
// (Value → string), mirroring inspector.ts, so it's unit-testable without the
// DOM. The headline beat is the ⬚ gap: an aggregated whose group rows are still
// null renders real group keys with empty cells, which fill with numbers the
// instant the column-pick is typed.

import type { Value } from "../core/eval";
import { elemLabel } from "../core/format";

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const GAP = "⬚"; // the unknown cell — a hole's value-level shadow

export function renderResult(value: Value): string {
  switch (value.kind) {
    case "aggregated":
      return aggregatedTable(value);
    case "grouped":
      return groupSizes([...value.groups].map(([k, rows]) => [k, rows.length]));
    case "grouped-column":
      return groupSizes([...value.perGroup].map(([k, cells]) => [k, cells.length]));
    case "frame":
      return frameSample(value);
    case "column":
      return columnSample(value);
    case "hole":
      return renderResult(value.env); // show the live env behind the hole
    case "indet":
      return `<div class="result-empty">incomplete</div>`;
  }
}

function aggregatedTable(v: Extract<Value, { kind: "aggregated" }>): string {
  // Echo the column's type in the value header (`sum · Currency[USD]`) once the
  // pick resolves — the gap state has no type yet, so it stays a bare `sum`.
  const opLabel = v.col ? `${v.op} · ${elemLabel(v.col.elem)}` : v.op;
  const head = `<tr><th>${esc(v.by || "")}</th><th class="result-num">${esc(opLabel)}</th></tr>`;
  const rows = [...v.perGroup]
    .map(([k, val]) =>
      val === null
        ? // a reserved slot — sized like the number that's coming, so the cell's
          // footprint doesn't shift when ⬚ fills in with a real value
          `<tr><td>${esc(k)}</td><td class="result-num result-gap"><span class="result-slot">${GAP}</span></td></tr>`
        : `<tr><td>${esc(k)}</td><td class="result-num">${cell(val)}</td></tr>`,
    )
    .join("");
  return `<table class="result-table">${head}${rows}</table>`;
}

const cell = (val: number | string | null): string =>
  val === null
    ? GAP
    : typeof val === "number"
      ? esc(Number.isInteger(val) ? String(val) : val.toFixed(2))
      : esc(truncate(val, 40));

function groupSizes(sizes: [string, number][]): string {
  const parts = sizes.map(([k, n], i) => `${k}: ${n}${i === 0 ? " rows" : ""}`);
  return `<div class="result-sizes">${esc(parts.join(" · "))}</div>`;
}

function frameSample(v: Extract<Value, { kind: "frame" }>): string {
  const names = [...v.schema.columns.keys()];
  const head = `<tr>${names.map((n) => `<th>${esc(n)}</th>`).join("")}</tr>`;
  const body = v.rows
    .slice(0, 5)
    .map(
      (r) => `<tr>${names.map((n) => `<td>${esc(r[n] ?? "")}</td>`).join("")}</tr>`,
    )
    .join("");
  const more =
    v.rows.length > 5
      ? `<div class="result-more">… ${v.rows.length - 5} more rows</div>`
      : "";
  return `<table class="result-table">${head}${body}</table>${more}`;
}

function columnSample(v: Extract<Value, { kind: "column" }>): string {
  const head = `<tr><th>${esc(v.name)}</th></tr>`;
  const body = v.cells
    .slice(0, 8)
    .map((c) => `<tr><td>${esc(c)}</td></tr>`)
    .join("");
  return `<table class="result-table">${head}${body}</table>`;
}

const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

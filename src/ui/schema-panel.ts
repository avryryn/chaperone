// schema-panel.ts — the persistent "WHY" panel: every column of the active
// dataset, its full detector cascade, and (the payoff) a click action on any
// rejected rung with a culprit — "treat '<value>' as null" — that coerces the
// value and lets the panel drive a real recompute, not just an explanation.
// Notebook-first means the cascade itself (the Key/Currency/Email/... rungs)
// is off by default — a global "Show reasoning" toggle reveals it — but the
// coerce action is the actual payoff, not explanation, so it's hoisted into an
// always-visible line per column regardless of the toggle (deduped by the
// underlying bad value, since several rungs often reject the same culprit).
// Mirrors inspector.ts's shape: a pure render function plus a small class
// holding the one delegated click listener (rows are rebuilt on every
// recompute, so the listener can't be per-row).

import type { Derivation, DetectorAttempt, Row } from "../core/infer";

export type ColumnPanel = {
  name: string;
  derivation: Derivation;
  /** This column's currently-coerced-to-null values (the undo list). */
  overrides: Set<string>;
  /** This column's flip-history lines, oldest first (the sample-size beat). */
  flipLog: string[];
};

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const GLYPH: Record<DetectorAttempt["verdict"], string> = {
  winner: "✓",
  rejected: "✗",
  "not-reached": "·",
};

/** The offending value, resolved from the live rows via the rung's `highlight`
 *  index (a culprit highlight is always the single row that broke the rule). */
const coerceButton = (col: string, a: DetectorAttempt, rows: Row[]): string => {
  const value = rows[a.highlight[0]][col];
  return (
    `<button class="schema-coerce" data-col="${esc(col)}" ` +
    `data-value="${esc(value)}" data-action="coerce">treat "${esc(value)}" as null</button>`
  );
};

/** One cascade rung. A rejected rung with a culprit gets a click action. */
function attemptRow(col: string, a: DetectorAttempt, rows: Row[]): string {
  const cls = a.verdict === "not-reached" ? "schema-skip" : `schema-${a.verdict}`;
  const action = a.verdict === "rejected" && a.culprit ? coerceButton(col, a, rows) : "";
  return (
    `<div class="schema-attempt ${cls}">` +
    `<span class="schema-glyph">${GLYPH[a.verdict]}</span>` +
    `<span class="schema-detname">${esc(a.name)}</span>` +
    `<span class="schema-detail-wrap"><span class="schema-detail">${esc(a.detail)}</span>${action}</span>` +
    `</div>`
  );
}

/** The always-visible payoff, independent of the reasoning toggle: one coerce
 *  button per distinct bad value the cascade found, regardless of which rung
 *  flagged it first — several rungs (Key, Email, Date, ...) often reject the
 *  same culprit, and this collapses those into a single actionable line. */
function actionsRow(c: ColumnPanel, rows: Row[]): string {
  // Only a column that fell through to free text needs repair; otherwise every
  // typed column would offer to null a valid value (Key rejects any email).
  if (c.derivation.attempts.find((a) => a.verdict === "winner")?.name !== "string") return "";
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const a of c.derivation.attempts) {
    if (a.verdict !== "rejected" || !a.culprit) continue;
    const value = rows[a.highlight[0]][c.name];
    if (seen.has(value) || c.overrides.has(value)) continue;
    seen.add(value);
    lines.push(
      `<div class="schema-action">` +
        `<span class="schema-detail">${esc(a.detail)}</span>${coerceButton(c.name, a, rows)}` +
        `</div>`,
    );
  }
  return lines.length ? `<div class="schema-actions">${lines.join("")}</div>` : "";
}

function overridesRow(col: string, overrides: Set<string>): string {
  if (overrides.size === 0) return "";
  const chips = [...overrides]
    .map(
      (v) =>
        `<span class="schema-override">null ← "${esc(v)}" ` +
        `<button data-col="${esc(col)}" data-value="${esc(v)}" data-action="uncoerce">✕</button></span>`,
    )
    .join("");
  return `<div class="schema-overrides">${chips}</div>`;
}

function flipLogRow(log: string[]): string {
  if (log.length === 0) return "";
  return `<div class="schema-flips">${log.map((l) => `<div>→ ${esc(l)}</div>`).join("")}</div>`;
}

function columnBlock(c: ColumnPanel, rows: Row[]): string {
  const winner = c.derivation.attempts.find((a) => a.verdict === "winner");
  const head =
    `<div class="schema-col-head">` +
    `<span class="schema-col-name">${esc(c.name)}</span>` +
    `<span class="schema-col-type">${esc(winner ? winner.name : "?")}</span>` +
    `</div>`;
  const actions = actionsRow(c, rows);
  const cascade =
    `<div class="schema-cascade">` +
    c.derivation.attempts.map((a) => attemptRow(c.name, a, rows)).join("") +
    `</div>`;
  return (
    `<div class="schema-col">${head}${actions}${cascade}` +
    `${overridesRow(c.name, c.overrides)}${flipLogRow(c.flipLog)}</div>`
  );
}

function toolbarRow(showReasoning: boolean): string {
  const label = showReasoning ? "Hide reasoning" : "Show reasoning";
  return (
    `<div class="schema-toolbar">` +
    `<button type="button" class="schema-reasoning-toggle" data-action="toggle-reasoning">${label}</button>` +
    `</div>`
  );
}

export function renderSchemaPanel(columns: ColumnPanel[], rows: Row[], showReasoning: boolean): string {
  if (columns.length === 0) return "";
  return toolbarRow(showReasoning) + columns.map((c) => columnBlock(c, rows)).join("");
}

/** The panel widget: one delegated click listener, dispatching to
 *  host-supplied callbacks — mirrors CursorInspector's onPreview shape. */
export class SchemaPanel {
  onCoerce: (column: string, value: string) => void = () => {};
  onUncoerce: (column: string, value: string) => void = () => {};

  constructor(private readonly dom: HTMLElement) {
    this.dom.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest("button[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      if (action === "toggle-reasoning") {
        const showing = this.dom.classList.toggle("show-reasoning");
        btn.textContent = showing ? "Hide reasoning" : "Show reasoning";
        return;
      }
      const column = btn.getAttribute("data-col")!;
      const value = btn.getAttribute("data-value")!;
      if (action === "coerce") this.onCoerce(column, value);
      else this.onUncoerce(column, value);
    });
  }

  render(columns: ColumnPanel[], rows: Row[]): void {
    // The toggle's own state lives on `dom`'s classList, which innerHTML
    // replacement below doesn't touch — read it back so re-renders (every
    // recompute) don't reset "show reasoning" to off.
    const showReasoning = this.dom.classList.contains("show-reasoning");
    this.dom.innerHTML = renderSchemaPanel(columns, rows, showReasoning);
  }
}

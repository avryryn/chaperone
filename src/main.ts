// main.ts — app entry. Wires the notebook to the datasets: every keystroke
// re-runs the whole cell chain (parse → statics → eval) and refreshes each
// cell's live footer and the drift banner. Each pd.read_csv("…") reads its own
// file; pointing the script at the next quarter's export means editing that
// path, and the analysis cells below it stay untouched — which is the demo.

import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import salesCsv from "./data/sales.csv?raw";
import salesQ4Csv from "./data/sales_q4.csv?raw";
import salesLatamCsv from "./data/sales_latam.csv?raw";
import salesCorruptCsv from "./data/sales_corrupt.csv?raw";
import salesStreamCsv from "./data/sales_stream.csv?raw";
import salesMessyCsv from "./data/sales_messy.csv?raw";
import ordersCsv from "./data/orders.csv?raw";
import ordersQ4Csv from "./data/orders_q4.csv?raw";
import { inferFrame, loadCSV, traceColumn } from "./core/infer";
import type { SchemaType } from "./core/schema";
import { diffSchema, diffMarks, attributeFlip, type FlipView } from "./core/drift";
import { renderDrift } from "./ui/drift-banner";
import { Notebook, type Dataset } from "./ui/notebook";
import { SchemaPanel, type ColumnPanel } from "./ui/schema-panel";

// Custom static analysis means we never use Monaco's language workers — only
// the core editor worker is needed.
self.MonacoEnvironment = { getWorker: () => new editorWorker() };

// Load every dataset once (schema + rows) — the "files on disk" a
// pd.read_csv("…") can name. The rows are what eval.ts runs the pipelines over.
const DATA = new Map<string, Dataset>([
  ["sales.csv", loadCSV(salesCsv)],
  ["sales_q4.csv", loadCSV(salesQ4Csv)],
  ["sales_latam.csv", loadCSV(salesLatamCsv)],
  ["sales_corrupt.csv", loadCSV(salesCorruptCsv)],
  ["sales_stream.csv", loadCSV(salesStreamCsv)],
  ["sales_messy.csv", loadCSV(salesMessyCsv)],
  ["orders.csv", loadCSV(ordersCsv)],
  ["orders_q4.csv", loadCSV(ordersQ4Csv)],
]);
const FILES = [...DATA.keys()];

// Two live-editable dimensions on top of the loaded CSVs, both keyed by file:
// the schema panel's "treat as null" coercions, and the sample-size counter's
// row truncation. Neither touches `DATA` (the pristine load) — both apply
// fresh in `activeData`.
const coercions = new Map<string, Map<string, Set<string>>>();
let sampleSize: number | null = null; // rows visible for the ACTIVE file; null = full

// ?baseline=orders.csv&cells=<newline-separated> override the demo (used by
// figures/fig1/capture.mjs); the default demo is unchanged without them.
const params = new URLSearchParams(location.search);

/** The file the schema panel, row counter, and drift banner follow: the first
 *  pd.read_csv("…") in the notebook that names a known file. While a path is
 *  mid-edit (no known file), it keeps the last one so the panel doesn't blank.
 *  ponytail: a regex over cell text, so a read_csv inside a string literal
 *  counts; walk the parsed programs if that ever matters. */
let currentFile = "";
function scriptFile(): string {
  for (const cell of notebook.cells) {
    for (const m of cell.model.getValue().matchAll(/read_csv\(\s*["']([^"'\n]*)["']/g)) {
      if (DATA.has(m[1])) return m[1];
    }
  }
  return currentFile;
}

/** The active dataset. Inference only depends on the file, the row count, and
 *  the coercions, so it's cached on those and a keystroke reuses it (it used
 *  to re-infer 4x per edit; see bench/latency.ts). */
let coercionVersion = 0; // bumped on every coercion change
let cached: { key: string; data: Dataset } | null = null;
const dataKey = () => `${currentFile}|${sampleSize}|${coercionVersion}`;
function activeData(): Dataset {
  const key = dataKey();
  if (cached?.key === key) return cached.data;
  const full = DATA.get(currentFile)!;
  const rows = sampleSize !== null ? full.rows.slice(0, sampleSize) : full.rows;
  cached = { key, data: { schema: inferFrame(rows, coercions.get(currentFile)), rows } };
  return cached.data;
}

function addCoercion(file: string, column: string, value: string): void {
  let byColumn = coercions.get(file);
  if (!byColumn) coercions.set(file, (byColumn = new Map()));
  let values = byColumn.get(column);
  if (!values) byColumn.set(column, (values = new Set()));
  values.add(value);
  coercionVersion++;
  notebook.recompute();
}

function removeCoercion(file: string, column: string, value: string): void {
  const byColumn = coercions.get(file);
  byColumn?.get(column)?.delete(value);
  // Drop empty entries so "no coercions" reads as no drift from the baseline.
  if (byColumn?.get(column)?.size === 0) byColumn.delete(column);
  if (byColumn?.size === 0) coercions.delete(file);
  coercionVersion++;
  notebook.recompute();
}

// Drift is measured against a fixed baseline: the file the script read when
// the page opened, pristine (no coercions, no truncation). On the "before"
// side every filename resolves to the baseline schema, so the diff re-checks
// the same cells as if cell 1 still read the baseline file.
const BASELINE = params.get("baseline") ?? "orders.csv";
currentFile = BASELINE;
const baselineFrames = new Map(FILES.map((f) => [f, DATA.get(BASELINE)!.schema]));

// Each filename resolves to its own file; the followed file gets the row
// truncation and coercions. An unknown name is simply absent, so its
// read_csv synthesizes unknown and evaluates to nothing.
const notebook: Notebook = new Notebook(
  document.getElementById("notebook")!,
  () => {
    const file = scriptFile();
    if (file !== currentFile) {
      currentFile = file;
      resetRowCounter();
    }
    const active = activeData();
    return new Map(FILES.map((f) => [f, f === currentFile ? active : DATA.get(f)!]));
  },
);

// The on-load cells are the script of Section 3 of the writing sample: a load,
// then revenue and units sold by region. Editing cell 1 to read orders_q4.csv
// shows the drift banner; the sales_* files are earlier demos.
const CELLS = params.get("cells")?.split("\n") ?? [
  `df = pd.read_csv("orders.csv")`,
  `revenue = df.groupby("region")["amount_usd"].sum()`,
  `units = df.groupby("region")["quantity"].sum()`,
];
for (const src of CELLS) notebook.addCell(src);

/** The drift banner, shown only when the active data differs from the baseline.
 *  Cells are diffed in order with variable bindings chained on BOTH sides, so a
 *  flip in a late cell caused by a binding from cell 1 is still attributed. */
function updateDrift() {
  const banner = document.getElementById("drift-banner")!;
  let html = "";
  // A coercion or truncation applied to the baseline file itself also counts as
  // drift vs. the pristine baseline — the guard can't just be "different file".
  const liveEdited = sampleSize !== null || (coercions.get(currentFile)?.size ?? 0) > 0;
  if (currentFile !== BASELINE || liveEdited) {
    const active = activeData();
    const frames = new Map(FILES.map((f) => [f, (f === currentFile ? active : DATA.get(f)!).schema] as const));
    const envBefore = new Map<string, SchemaType>();
    const envAfter = new Map<string, SchemaType>();
    const flips: FlipView[] = [];
    notebook.cells.forEach((cell, i) => {
      for (const f of diffMarks(cell.program, baselineFrames, frames, envBefore, envAfter)) {
        flips.push({ ...attributeFlip(cell.program, f), cell: i + 1, gained: f.gained });
      }
    });
    html = renderDrift(diffSchema(DATA.get(BASELINE)!.schema, active.schema), flips, currentFile === BASELINE ? BASELINE : `${BASELINE}, now reading ${currentFile}`);
  }
  banner.innerHTML = html;
  banner.hidden = html === "";
}

// The schema panel: every column of the active dataset, its full cascade, and
// (feature 1) the "treat as null" coercion action on any rejected culprit rung.
const schemaPanel = new SchemaPanel(document.getElementById("schema-panel")!);
schemaPanel.onCoerce = (column, value) => addCoercion(currentFile, column, value);
schemaPanel.onUncoerce = (column, value) => removeCoercion(currentFile, column, value);

// Per-column flip history for the sample-size beat: "was Int, became
// Currency[USD] at row 25" — logged whenever the cascade's winner changes
// between recomputes, keyed by file so switching datasets doesn't cross-wire.
const flipLogs = new Map<string, Map<string, string[]>>();
const lastWinner = new Map<string, Map<string, string>>();

function recordFlip(file: string, column: string, winnerName: string, atRow: number): void {
  let seen = lastWinner.get(file);
  if (!seen) lastWinner.set(file, (seen = new Map()));
  const prev = seen.get(column);
  seen.set(column, winnerName);
  if (prev === undefined || prev === winnerName) return; // first sighting, or unchanged
  let logs = flipLogs.get(file);
  if (!logs) flipLogs.set(file, (logs = new Map()));
  logs.set(column, [...(logs.get(column) ?? []), `${prev} → ${winnerName} at row ${atRow}`]);
}

// The panel only depends on the data, so a keystroke skips re-tracing.
let panelKey: string | null = null;
function updateSchemaPanel() {
  if (panelKey === dataKey()) return;
  panelKey = dataKey();
  const { schema, rows } = activeData();
  const overrides = coercions.get(currentFile);
  const atRow = sampleSize ?? rows.length;
  const columns: ColumnPanel[] = [...schema.columns.keys()].map((name) => {
    const forColumn = overrides?.get(name);
    const derivation = traceColumn(name, rows.map((r) => r[name]), forColumn);
    const winner = derivation.attempts.find((a) => a.verdict === "winner");
    if (winner) recordFlip(currentFile, name, winner.name, atRow);
    return {
      name,
      derivation,
      overrides: forColumn ?? new Set(),
      flipLog: flipLogs.get(currentFile)?.get(name) ?? [],
    };
  });
  schemaPanel.render(columns, rows);
}

notebook.onRecompute = () => {
  updateDrift();
  updateSchemaPanel();
};

// The sample-size counter: stepping (or typing) a row count truncates the
// ACTIVE file's rows at the same activeData() indirection the data swap uses,
// so squiggles and result panes react live — not just a schema-panel preview.
// Freely settable either way, so the user can replay growth or rewind a flip.
const rowCounter = document.getElementById("row-count") as HTMLInputElement;
const rowLabel = document.getElementById("row-count-label")!;
const rowDec = document.getElementById("row-count-dec") as HTMLButtonElement;
const rowInc = document.getElementById("row-count-inc") as HTMLButtonElement;

// Clamps to [1, total] — a typed value can be out of range or non-numeric
// mid-edit — then applies it as `sampleSize`, the label, and the +/- buttons'
// disabled-at-the-ends state. Returns the clamped value so callers can snap
// the field's own text back in line (typing doesn't self-clamp; stepping does).
function applyRowCount(n: number): number {
  const total = DATA.get(currentFile)!.rows.length;
  const clamped = Number.isFinite(n) ? Math.min(total, Math.max(1, Math.trunc(n))) : total;
  sampleSize = clamped === total ? null : clamped;
  rowLabel.textContent = `${clamped} / ${total} rows`;
  rowDec.disabled = clamped <= 1;
  rowInc.disabled = clamped >= total;
  return clamped;
}

function resetRowCounter(): void {
  const total = DATA.get(currentFile)!.rows.length;
  rowCounter.min = "1";
  rowCounter.max = String(total);
  rowCounter.value = String(applyRowCount(total));
}

rowCounter.addEventListener("input", () => {
  applyRowCount(Number(rowCounter.value));
  notebook.recompute();
});

rowCounter.addEventListener("change", () => {
  rowCounter.value = String(applyRowCount(Number(rowCounter.value)));
});

rowDec.addEventListener("click", () => {
  rowCounter.value = String(applyRowCount(Number(rowCounter.value) - 1));
  notebook.recompute();
});

rowInc.addEventListener("click", () => {
  rowCounter.value = String(applyRowCount(Number(rowCounter.value) + 1));
  notebook.recompute();
});

document.getElementById("add-cell")!.addEventListener("click", () => {
  const cell = notebook.addCell();
  notebook.recompute();
  cell.editor.focus();
});

resetRowCounter();
notebook.recompute();

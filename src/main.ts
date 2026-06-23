// main.ts — app entry. Wires the single source of truth: every keystroke (and
// every data-source swap) re-parses, re-runs the statics walk against the
// active schema, and refreshes all four surfaces. The data swap leaves the code
// untouched — only the upstream data moves — which is the whole demo.

import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import salesCsv from "./data/sales.csv?raw";
import salesQ4Csv from "./data/sales_q4.csv?raw";
import salesLatamCsv from "./data/sales_latam.csv?raw";
import salesCorruptCsv from "./data/sales_corrupt.csv?raw";
import { loadCSV, traceColumn } from "./infer";
import type { FrameType } from "./schema";
import { parse, nodeAt } from "./parse";
import { buildInfoMap } from "./statics";
import { evalProgram, type Value } from "./eval";
import { renderResult } from "./result";
import { renderDatasetPreview } from "./preview";
import { diffSchema, diffMarks, attributeFlip, renderDrift } from "./drift";
import {
  installProviders,
  computeMarkers,
  MARKER_OWNER,
  type AnalysisState,
} from "./editor";
import { CursorInspector, renderInspector } from "./inspector";

// Custom static analysis means we never use Monaco's language workers — only
// the core editor worker is needed.
self.MonacoEnvironment = { getWorker: () => new editorWorker() };

// The on-load program is a showcase: each line exercises a different schema
// judgment. Two lines carry static catches you see immediately as squiggles
// (a non-numeric .sum(), an unknown column); the clean aggregations drive the
// live pane and the drift banner on a data swap. (The DSL has no comments —
// the variable names do the labelling.)
const SAMPLE = `df = load("sales.csv")

email_blob = df.groupby("region")["customer_email"].sum()
profit = df.groupby("region")["profit"].sum()

avg_ticket = df.groupby("region")["amount_usd"].mean()
revenue = df.groupby("region")["amount_usd"].sum()
`;

const editor = monaco.editor.create(document.getElementById("editor")!, {
  value: SAMPLE,
  language: "python", // tokenizer/coloring only; all semantics are ours
  fontFamily: "var(--mono)",
  fontSize: 14,
  minimap: { enabled: false },
  lineNumbers: "on",
  scrollBeyondLastLine: false,
  automaticLayout: true,
});
const model = editor.getModel()!;

// Load every dataset once (schema + rows); the toggle chooses which one backs
// every load() — the rows are what eval.ts runs the live pipeline over. A Map so
// uploads (the Dataset tab) can register new datasets at runtime.
type Dataset = ReturnType<typeof loadCSV>;
const DATA = new Map<string, Dataset>([
  ["sales.csv", loadCSV(salesCsv)],
  ["sales_q4.csv", loadCSV(salesQ4Csv)],
  ["sales_latam.csv", loadCSV(salesLatamCsv)],
  ["sales_corrupt.csv", loadCSV(salesCorruptCsv)],
]);
let FILES = [...DATA.keys()];
const select = document.getElementById("data-source") as HTMLSelectElement;
const activeData = (): Dataset => DATA.get(select.value)!;

// Drift is measured against a fixed baseline — the default dataset. On any swap
// the banner names what changed and which op now warns; back on the baseline it
// stays hidden. Every filename resolves to the baseline schema so the diff
// re-checks the SAME load() against before/after data (as recompute does).
const BASELINE = "sales.csv";
let baselineFrames = new Map<string, FrameType>();
/** Map every known filename to the fixed baseline schema (the drift "before"
 *  side). Rebuilt whenever FILES grows so uploads participate in the diff. */
function rebuildBaseline() {
  baselineFrames = new Map(FILES.map((file) => [file, DATA.get(BASELINE)!.schema]));
}
rebuildBaseline();

// The analysis the providers + inspector read from.
const state: AnalysisState = { program: parse(SAMPLE), info: new Map() };
const inspector = new CursorInspector(editor);

// The live data the last recompute ran against, so the inspector's hover-preview
// can re-run the same pipeline with one hole filled. Refreshed each recompute.
let liveData = new Map<string, ReturnType<typeof loadCSV>>();
// The hole the inspector is currently pinned to — the target a hover preview fills.
let inspectorHoleId: number | null = null;

/** Re-parse + re-analyze against the active data, then refresh squiggles and the
 *  live result pane. Both halves resolve every filename to the selected dataset. */
function recompute() {
  state.program = parse(model.getValue());
  const data = activeData();
  liveData = new Map(FILES.map((file) => [file, data] as const));
  const frames = new Map(FILES.map((file) => [file, data.schema] as const));
  state.info = buildInfoMap(state.program, frames);
  monaco.editor.setModelMarkers(
    model,
    MARKER_OWNER,
    computeMarkers(state.program, state.info, model),
  );
  updateResult(evalProgram(state.program, liveData).last);

  // Drift "what breaks": only when the active data differs from the baseline.
  let driftHtml = "";
  if (select.value !== BASELINE) {
    const flips = diffMarks(state.program, baselineFrames, frames).map((f) => ({
      ...attributeFlip(state.program, f),
      line: model.getPositionAt(f.node.span[0]).lineNumber,
      gained: f.gained,
    }));
    driftHtml = renderDrift(diffSchema(DATA.get(BASELINE)!.schema, data.schema), flips, BASELINE);
  }
  updateDrift(driftHtml);
  updateInspector();
  updatePreview();
}

// The HTML the pane currently shows. We only rewrite it when it actually
// changes, so the cells' fill animation fires exactly on the gap→number fill and
// the data-swap — not on every unrelated keystroke.
let lastResultHtml = "";

/** Render the last statement's live value into the result pane (no-op if the
 *  rendered HTML is unchanged, which keeps the fill animation meaningful). */
function updateResult(value: Value) {
  const body = document.getElementById("result-body");
  if (!body) return;
  const html = renderResult(value);
  if (html === lastResultHtml) return;
  lastResultHtml = html;
  body.innerHTML = html;
}

/** Render the drift banner above the result pane, hiding it when nothing drifted
 *  (the baseline dataset, or a program where no op's check flipped). */
function updateDrift(html: string) {
  const banner = document.getElementById("drift-banner");
  if (!banner) return;
  banner.innerHTML = html;
  banner.hidden = html === "";
}

// The column whose derivation ("how?") panel is currently unfolded, if any.
let expandedCol: string | null = null;

/** Render the Dataset tab's preview (inferred type per column + sample rows) for
 *  the active data source, so it tracks both uploads and data-source swaps. If a
 *  column is expanded, trace its derivation on demand and unfold it inline. */
function updatePreview() {
  const host = document.getElementById("dataset-preview");
  if (!host) return;
  const { schema, rows } = activeData();
  const expanded =
    expandedCol && schema.columns.has(expandedCol)
      ? { col: expandedCol, derivation: traceColumn(expandedCol, rows.map((r) => r[expandedCol!] ?? "")) }
      : undefined;
  host.innerHTML = renderDatasetPreview(schema, rows, expanded);
}

/** Show the context inspector when the cursor sits in a column-pick hole, and
 *  remember which hole so a hover preview can fill it. */
function updateInspector() {
  const position = editor.getPosition();
  const node = position && nodeAt(state.program, model.getOffsetAt(position));
  const bundle = node && state.info.get(node.id);
  const html = bundle ? renderInspector(bundle) : null;
  if (position && html && node) {
    inspectorHoleId = node.id;
    inspector.show(position, html);
  } else {
    inspectorHoleId = null;
    inspector.hide();
  }
}

/** The inspector→pane connection: hovering a candidate runs the whole pipeline
 *  with that column filled into the pinned hole and previews it in the pane;
 *  `null` (mouse left the inspector) restores the actual result. */
inspector.onPreview = (col) => {
  const fills =
    col !== null && inspectorHoleId !== null
      ? new Map([[inspectorHoleId, col]])
      : new Map<number, string>();
  updateResult(evalProgram(state.program, liveData, fills).last);
};

installProviders("python", () => state);
model.onDidChangeContent(recompute);
editor.onDidChangeCursorPosition(updateInspector);
select.addEventListener("change", recompute);

// --- Dataset tab: upload + top-level view switch ---------------------------

const upload = document.getElementById("upload") as HTMLInputElement;
const datasetName = document.getElementById("dataset-name")!;
const datasetError = document.getElementById("dataset-error")!;

const MAX_ROWS = 500; // demo-shaped: cap inputs so eval stays snappy per keystroke

function showError(msg: string) {
  datasetError.textContent = msg;
  datasetError.hidden = false;
}

/** Read the chosen CSV, infer its schema, register it as a new data source, and
 *  select it — so the preview shows it and the Editor tab's live pipeline runs
 *  over it. Demo-shaped: small clean CSVs (naive parse, ~12-row-tuned detectors). */
upload.addEventListener("change", async () => {
  const file = upload.files?.[0];
  upload.value = ""; // allow re-uploading the same filename
  if (!file) return;
  datasetError.hidden = true;
  try {
    const text = (await file.text()).trim().split(/\r?\n/).slice(0, MAX_ROWS + 1).join("\n");
    const dataset = loadCSV(text);
    if (dataset.rows.length === 0 || dataset.schema.columns.size === 0) {
      showError("Could not read any rows — expected a header row plus data.");
      return;
    }
    const isNew = !DATA.has(file.name); // re-uploading a known name just refreshes it
    DATA.set(file.name, dataset);
    if (isNew) {
      FILES = [...DATA.keys()];
      rebuildBaseline();
      select.add(new Option(file.name, file.name));
    }
    select.value = file.name;
    datasetName.textContent = `${file.name} · ${dataset.rows.length} rows`;
    recompute();
  } catch {
    showError("Could not parse that file as CSV.");
  }
});

const tabs = [...document.querySelectorAll<HTMLButtonElement>("#tabs .tab")];
function switchView(view: string) {
  document.body.classList.toggle("view-dataset", view === "dataset");
  for (const tab of tabs)
    tab.setAttribute("aria-selected", String(tab.dataset.view === view));
  if (view === "editor") editor.layout(); // relayout Monaco after being hidden
}
for (const tab of tabs)
  tab.addEventListener("click", () => switchView(tab.dataset.view!));

// --- Dataset tab: the type-derivation viz ----------------------------------
// #dataset-preview is stable (we only swap its innerHTML), so these delegated
// listeners survive every re-render — same pattern as the cursor inspector.
const previewHost = document.getElementById("dataset-preview")!;

// Click a column's type cell → toggle its derivation ("how?") panel.
previewHost.addEventListener("click", (e) => {
  const cell = (e.target as HTMLElement).closest<HTMLElement>(".prev-type[data-col]");
  if (!cell) return;
  expandedCol = expandedCol === cell.dataset.col ? null : cell.dataset.col!;
  updatePreview();
});

const clearHighlight = () =>
  previewHost
    .querySelectorAll(".cell-highlight, .cell-culprit")
    .forEach((el) => el.classList.remove("cell-highlight", "cell-culprit"));

// Hover a cascade step / stat fact → glow the exact sample cells it points at:
// the justifying cells (amber) for a rule that held, the breaking cell (red) for
// one that didn't. This is the link from the abstract judgment to the data.
previewHost.addEventListener("mouseover", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>("[data-highlight]");
  if (!row || !row.dataset.highlight) return;
  clearHighlight();
  const cls = row.dataset.culprit === "true" ? "cell-culprit" : "cell-highlight";
  for (const i of row.dataset.highlight.split(","))
    previewHost
      .querySelector(`td[data-col="${CSS.escape(row.dataset.col!)}"][data-row="${i}"]`)
      ?.classList.add(cls);
});
previewHost.addEventListener("mouseout", (e) => {
  if ((e.target as HTMLElement).closest("[data-highlight]")) clearHighlight();
});

recompute();

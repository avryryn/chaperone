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
import { loadCSV } from "./infer";
import { parse, nodeAt } from "./parse";
import { buildInfoMap } from "./statics";
import { evalProgram, type Value } from "./eval";
import { renderResult } from "./result";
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
// every load() — the rows are what eval.ts runs the live pipeline over.
const DATA = {
  "sales.csv": loadCSV(salesCsv),
  "sales_q4.csv": loadCSV(salesQ4Csv),
  "sales_latam.csv": loadCSV(salesLatamCsv),
  "sales_corrupt.csv": loadCSV(salesCorruptCsv),
};
const FILES = Object.keys(DATA);
const select = document.getElementById("data-source") as HTMLSelectElement;
const activeData = () => DATA[select.value as keyof typeof DATA];

// Drift is measured against a fixed baseline — the default dataset. On any swap
// the banner names what changed and which op now warns; back on the baseline it
// stays hidden. Every filename resolves to the baseline schema so the diff
// re-checks the SAME load() against before/after data (as recompute does).
const BASELINE = "sales.csv";
const baselineFrames = new Map(FILES.map((file) => [file, DATA[BASELINE].schema] as const));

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
    driftHtml = renderDrift(diffSchema(DATA[BASELINE].schema, data.schema), flips, BASELINE);
  }
  updateDrift(driftHtml);
  updateInspector();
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
recompute();

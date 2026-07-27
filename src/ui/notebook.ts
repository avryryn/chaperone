// notebook.ts — the notebook surface: an ordered list of cells, each a small
// Monaco editor with a LIVE result footer directly beneath it. The cells share
// one program state: variable bindings (types and values) thread from each cell
// into the next, so editing cell 1 re-runs everything below it. This is the
// value-liveness surface — every keystroke and every data swap re-parses,
// re-analyzes, re-evals the whole chain and refreshes every footer.

import * as monaco from "monaco-editor";
import { parse, nodeAt, type Program } from "../core/parse";
import { buildInfoMap } from "../core/statics";
import type { InfoMap } from "../core/info";
import type { SchemaType, FrameType } from "../core/schema";
import { evalProgram, type Value, type Row } from "../core/eval";
import { renderResult } from "./result";
import { installProviders, computeMarkers, MARKER_OWNER } from "./editor";
import { CursorInspector, renderInspector } from "./inspector";

export type Dataset = { schema: FrameType; rows: Row[] };

export interface Cell {
  root: HTMLElement;
  editor: monaco.editor.IStandaloneCodeEditor;
  model: monaco.editor.ITextModel;
  resultEl: HTMLElement;
  inspector: CursorInspector;
  program: Program;
  info: InfoMap;
  /** The footer HTML currently shown — only rewritten on change, so the fill
   *  animation fires exactly on the gap→number fill and the data swap. */
  lastHtml: string;
  /** The hole the inspector is pinned to — the target a hover preview fills. */
  inspectorHoleId: number | null;
}

const NO_FILLS = new Map<number, string>();

const CELL_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  fontFamily: "var(--mono)",
  fontSize: 14,
  minimap: { enabled: false },
  lineNumbers: "off",
  glyphMargin: false,
  folding: false,
  lineDecorationsWidth: 6,
  lineNumbersMinChars: 0,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  wordWrap: "off",
  scrollbar: { vertical: "hidden", horizontal: "auto", alwaysConsumeMouseWheel: false },
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  renderLineHighlight: "none",
  // Cell editors are short; hover/suggest/inspector widgets must escape them.
  fixedOverflowWidgets: true,
  padding: { top: 10, bottom: 10 },
};

export class Notebook {
  readonly cells: Cell[] = [];
  /** Fires after every full recompute — the host refreshes the drift banner here. */
  onRecompute: () => void = () => {};
  private focused: Cell | null = null;

  constructor(
    private readonly host: HTMLElement,
    /** Live data by filename; the host resolves every filename to the ACTIVE
     *  dataset, which is what makes the data-source swap move the numbers. */
    private readonly getData: () => Map<string, Dataset>,
  ) {
    // One registration serves every cell: providers resolve state by model.
    installProviders("python", (model) => {
      const cell = this.cells.find((c) => c.model === model);
      return cell ? { program: cell.program, info: cell.info } : null;
    });
  }

  /** Create a cell (after `after`, or at the end). The caller recomputes. */
  addCell(source = "", after?: Cell): Cell {
    const root = document.createElement("section");
    root.className = "cell";
    const editorHost = document.createElement("div");
    editorHost.className = "cell-editor";
    const resultEl = document.createElement("div");
    resultEl.className = "cell-result";
    const del = document.createElement("button");
    del.className = "cell-delete";
    del.title = "delete cell";
    del.textContent = "×";
    root.append(del, editorHost, resultEl);

    const at = after ? this.cells.indexOf(after) + 1 : this.cells.length;
    this.host.insertBefore(root, this.cells[at]?.root ?? null);

    const model = monaco.editor.createModel(source, "python");
    const editor = monaco.editor.create(editorHost, { ...CELL_OPTIONS, model });

    // Cells size to their content — the editor never scrolls, the page does.
    const relayout = () => {
      editorHost.style.height = `${editor.getContentHeight()}px`;
      editor.layout();
    };
    editor.onDidContentSizeChange(relayout);
    relayout();

    const cell: Cell = {
      root,
      editor,
      model,
      resultEl,
      inspector: new CursorInspector(editor),
      program: parse(source),
      info: new Map(),
      lastHtml: "",
      inspectorHoleId: null,
    };
    cell.inspector.onPreview = (col) => this.preview(cell, col);

    model.onDidChangeContent(() => this.recompute());
    editor.onDidChangeCursorPosition(() => this.updateInspector(cell));
    editor.onDidFocusEditorWidget(() => (this.focused = cell));
    editor.onDidBlurEditorWidget(() => {
      cell.inspectorHoleId = null;
      cell.inspector.hide();
    });
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () =>
      this.focusNext(cell),
    );
    del.addEventListener("click", () => this.removeCell(cell));

    this.cells.splice(at, 0, cell);
    return cell;
  }

  removeCell(cell: Cell): void {
    const i = this.cells.indexOf(cell);
    if (i === -1) return;
    this.cells.splice(i, 1);
    if (this.focused === cell) this.focused = null;
    cell.editor.dispose();
    cell.model.dispose();
    cell.root.remove();
    if (this.cells.length === 0) this.addCell();
    this.recompute();
  }

  /** The single source of truth: re-parse + re-analyze + re-eval every cell in
   *  order, threading the variable bindings from one cell into the next. */
  recompute(): void {
    const data = this.getData();
    const frames = new Map([...data].map(([file, d]) => [file, d.schema] as const));
    const typeEnv = new Map<string, SchemaType>();
    for (const cell of this.cells) {
      cell.program = parse(cell.model.getValue());
      cell.info = buildInfoMap(cell.program, frames, typeEnv);
      monaco.editor.setModelMarkers(
        cell.model,
        MARKER_OWNER,
        computeMarkers(cell.program, cell.info, cell.model),
      );
    }
    this.renderResults();
    if (this.focused) this.updateInspector(this.focused);
    this.onRecompute();
  }

  /** The value pass alone: run the chain over the live rows and refresh every
   *  footer. `fill` previews a hovered candidate column in one cell's hole —
   *  downstream cells react too, because the bindings thread through. */
  private renderResults(fill?: { cell: Cell; map: Map<number, string> }): void {
    const data = this.getData();
    const valueEnv = new Map<string, Value>();
    for (const cell of this.cells) {
      const fills = fill && fill.cell === cell ? fill.map : NO_FILLS;
      const { last } = evalProgram(cell.program, data, fills, valueEnv);
      const html = cell.model.getValue().trim() ? renderResult(last) : "";
      if (html !== cell.lastHtml) {
        cell.lastHtml = html;
        cell.resultEl.innerHTML = html;
      }
    }
  }

  /** The inspector→footer connection: hovering a candidate runs the pipeline
   *  with that column filled into the pinned hole; `null` restores reality. */
  private preview(cell: Cell, col: string | null): void {
    this.renderResults(
      col !== null && cell.inspectorHoleId !== null
        ? { cell, map: new Map([[cell.inspectorHoleId, col]]) }
        : undefined,
    );
  }

  /** Show the context inspector when the cell's cursor sits in a hole with
   *  candidates, and remember which hole so a hover preview can fill it. */
  private updateInspector(cell: Cell): void {
    const position = cell.editor.getPosition();
    const node = position && nodeAt(cell.program, cell.model.getOffsetAt(position));
    const bundle = node && cell.info.get(node.id);
    const html = bundle ? renderInspector(bundle) : null;
    if (position && html && node) {
      cell.inspectorHoleId = node.id;
      cell.inspector.show(position, html);
    } else {
      cell.inspectorHoleId = null;
      cell.inspector.hide();
    }
  }

  /** Shift+Enter: move to the next cell, creating one at the end (notebook feel). */
  private focusNext(cell: Cell): void {
    const i = this.cells.indexOf(cell);
    let next = this.cells[i + 1];
    if (!next) {
      next = this.addCell("", cell);
      this.recompute();
    }
    next.editor.focus();
  }
}

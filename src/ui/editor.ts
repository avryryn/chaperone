// editor.ts — the three text-bound Monaco surfaces, all reading the same
// `InfoMap`: pre-run squiggles (markers), the hover, and ranked completion. The
// cursor inspector lives separately in inspector.ts. None of these compute
// anything about types — they only render what the statics walk already decided.

import * as monaco from "monaco-editor";
import { exprNodes, nodeAt, type Program, type Expr, type Span } from "../core/parse";
import type { InfoExp, InfoMap, Mark } from "../core/info";
import { schemaLabel, columnLabel } from "../core/format";
import { keyAnnotation, sumAnnotation } from "../core/matched";

export const MARKER_OWNER = "chaperone";

/** The latest analysis, read by the providers on demand. */
export interface AnalysisState {
  program: Program;
  info: InfoMap;
}

const spanToRange = (span: Span, model: monaco.editor.ITextModel): monaco.IRange => {
  const start = model.getPositionAt(span[0]);
  const end = model.getPositionAt(span[1]);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
};

/** A mismatch underlines the offending value; a warning underlines just the
 *  method (`.sum()`), not the whole chain it sits on. */
const markRange = (node: Expr): Span =>
  node.kind === "call" ? node.methodSpan : node.span;

/** Human-readable text for a mark — shared by the marker and the hover. */
function markMessage(node: Expr, mark: Mark): string {
  switch (mark.kind) {
    case "expectation-mismatch": {
      const found =
        mark.syn.kind === "column"
          ? `${node.kind === "str" ? node.value : "this"} : ${columnLabel(mark.syn)}`
          : schemaLabel(mark.syn);
      const hint = mark.hint ? ` ${mark.hint}` : "";
      return `Expected a ${schemaLabel(mark.ana)}; ${found}.${hint}`;
    }
    case "free-column":
      return `Unknown column "${mark.name}".`;
    case "unbound-name":
      return `"${mark.name}" is not defined.`;
    case "not-a-frame":
      return "Expected a DataFrame here.";
    case "no-frame":
      return `No DataFrame to pick "${mark.name}" from. Index one, as in df["${mark.name}"].`;
    case "unknown-file":
      return `No file named "${mark.file}" is loaded.`;
    case "nullable-aggregation": {
      const col = mark.column ?? "this column";
      const op = node.kind === "call" ? `.${node.method}()` : "the aggregation";
      return `${col} has ${mark.nulls} null${mark.nulls === 1 ? "" : "s"} — ${op} skips them.`;
    }
    case "high-cardinality-key":
      return `${mark.column} has ${mark.cardinality} distinct values in ${mark.rows} rows — grouping by it makes nearly one group per row.`;
  }
}

const severityOf = (mark: Mark): monaco.MarkerSeverity =>
  mark.kind === "nullable-aggregation" || mark.kind === "high-cardinality-key"
    ? monaco.MarkerSeverity.Warning
    : monaco.MarkerSeverity.Error;

/** Build the squiggle markers for the whole program. */
export function computeMarkers(
  program: Program,
  info: InfoMap,
  model: monaco.editor.ITextModel,
): monaco.editor.IMarkerData[] {
  const markers: monaco.editor.IMarkerData[] = [];
  for (const stmt of program.stmts) {
    if (!stmt.trailing) continue;
    markers.push({
      ...spanToRange(stmt.trailing, model),
      message: "Not part of the expression before it; ignored.",
      severity: monaco.MarkerSeverity.Error,
    });
  }
  for (const node of exprNodes(program)) {
    const bundle = info.get(node.id);
    if (!bundle) continue;
    for (const mark of bundle.marks) {
      markers.push({
        ...spanToRange(markRange(node), model),
        message: markMessage(node, mark),
        severity: severityOf(mark),
      });
    }
  }
  return markers;
}

/** The annotation a column earns at THIS hole, for the completion `detail`. */
function completionNote(bundle: InfoExp, name: string): string {
  const col = bundle.ctx.columns.get(name);
  if (!col) return "";
  if (bundle.ana.kind === "numeric-column") {
    const a = sumAnnotation(col);
    const verdict = `${a.ok ? "✓" : "✗"}${a.note ? " " + a.note : ""}`;
    return `${columnLabel(col)}  ${a.evidence ? `${verdict} · ${a.evidence}` : verdict}`;
  }
  const a = keyAnnotation(col);
  return `${columnLabel(col)}${a.label ? `  ${a.label} · ${a.evidence}` : ""}`;
}

/** Register hover + completion. Markers are pushed by the caller's pipeline.
 *  `getState` resolves the analysis for the given MODEL — a notebook has one
 *  model per cell, and the providers are registered once per language. */
export function installProviders(
  languageId: string,
  getState: (model: monaco.editor.ITextModel) => AnalysisState | null,
): void {
  monaco.languages.registerHoverProvider(languageId, {
    provideHover(model, position) {
      const state = getState(model);
      if (!state) return null;
      const { program, info } = state;
      const node = nodeAt(program, model.getOffsetAt(position));
      const bundle = node && info.get(node.id);
      if (!node || !bundle) return null;

      // A hard error (the column is absent / not a frame) makes the type
      // expectation moot — the marker already says "Unknown column", so showing
      // "expects numeric column" too would be the wrong message for the
      // condition. One fault, one message.
      const hardError = bundle.marks.some(
        (m) =>
          m.kind === "free-column" ||
          m.kind === "unbound-name" ||
          m.kind === "not-a-frame" ||
          m.kind === "no-frame" ||
          m.kind === "unknown-file",
      );
      const lines: string[] = [];
      if (bundle.synType.kind === "column") {
        const lead = node.kind === "str" ? `${node.value} : ` : "";
        lines.push(`\`${lead}${columnLabel(bundle.synType)}\``);
      } else if (bundle.ana.kind !== "unknown" && !hardError) {
        lines.push(`expects **${schemaLabel(bundle.ana)}**`);
      }
      // The marks are already Monaco markers, which the editor shows on hover;
      // re-listing them here is what printed every diagnostic twice.
      if (lines.length === 0) return null;

      return {
        range: spanToRange(node.span, model),
        contents: lines.map((value) => ({ value })),
      };
    },
  });

  monaco.languages.registerCompletionItemProvider(languageId, {
    triggerCharacters: ["(", "[", '"', "'"],
    provideCompletionItems(model, position) {
      const state = getState(model);
      if (!state) return { suggestions: [] };
      const { program, info } = state;
      const node = nodeAt(program, model.getOffsetAt(position));
      const bundle = node && info.get(node.id);
      if (!node || !bundle || bundle.dotLabels.length === 0) {
        return { suggestions: [] };
      }
      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const suggestions = bundle.dotLabels.map((name, i) => ({
        label: name,
        kind: monaco.languages.CompletionItemKind.Field,
        insertText: `"${name}"`,
        sortText: String(i).padStart(3, "0"), // preserve the data-driven rank
        detail: completionNote(bundle, name),
        range,
      }));
      return { suggestions };
    },
  });
}

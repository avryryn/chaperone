// inspector.ts — the cursor "context inspector": a Monaco content widget pinned
// at the hole that lists the live columns ranked + annotated for what the hole
// expects. This is Hazel's live context inspector, but the context is a
// data-derived schema. It is the one surface we render richly; everything else
// stays plain.

import * as monaco from "monaco-editor";
import type { InfoExp } from "../core/info";
import { columnLabel } from "../core/format";
import { keyAnnotation, sumAnnotation } from "../core/matched";

/** Build the inspector's inner HTML for a hole, or null when there's nothing to
 *  show (the cursor isn't in a column-pick). Columns come pre-ranked in
 *  `dotLabels`; the ✓/⚠/◀ marks are reused from matched.ts. */
export function renderInspector(info: InfoExp): string | null {
  if (info.dotLabels.length === 0) return null;
  const cols = info.ctx.columns;

  if (info.ana.kind === "column-name") {
    const rows = info.dotLabels.map((name) => {
      const col = cols.get(name)!;
      const a = keyAnnotation(col);
      const verdict =
        a.rank === "good" ? "◀ good key" : a.rank === "warn" ? "⚠ high cardinality" : "";
      // Show the cardinality count behind the verdict (no verdict → no count).
      const mark = verdict ? `${verdict} · ${a.evidence}` : "";
      return row(name, columnLabel(col), mark, a.rank);
    });
    return box("expects: column name", rows);
  }

  if (info.ana.kind === "numeric-column") {
    const rows = info.dotLabels.map((name) => {
      const col = cols.get(name)!;
      const a = sumAnnotation(col);
      const verdict = a.ok ? `✓${a.note ? ` ${a.note}` : ""}` : "✗ not summable";
      // Show the null tally .sum() would skip, when there is one.
      const mark = a.evidence ? `${verdict} · ${a.evidence}` : verdict;
      return row(name, columnLabel(col), mark, a.ok ? "good" : "warn");
    });
    return box("expects: numeric column (for .sum)", rows);
  }

  return null;
}

const esc = (s: string) =>
  s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const row = (name: string, type: string, mark: string, rank: string) =>
  `<div class="insp-row insp-${rank}" data-col="${esc(name)}">` +
  `<span class="insp-name">${esc(name)}</span>` +
  `<span class="insp-type">${esc(type)}</span>` +
  `<span class="insp-mark">${esc(mark)}</span>` +
  `</div>`;

const box = (title: string, rows: string[]) =>
  `<div class="insp-title">${esc(title)}</div>${rows.join("")}`;

/** The pinned widget itself. One instance per editor; `show`/`hide` move it. */
export class CursorInspector implements monaco.editor.IContentWidget {
  static readonly ID = "chaperone.cursor-inspector";
  // Notebook cells are short editors; the widget must escape their clip rect
  // (paired with `fixedOverflowWidgets: true` on the editor).
  readonly allowEditorOverflow = true;
  private readonly dom = document.createElement("div");
  private position: monaco.IPosition | null = null;

  /** Hovering a candidate row asks the host to preview that column's result in
   *  the pane; leaving the inspector restores the actual result (`null`). This is
   *  the inspector→pane connection — the email-garbage beat, live, before a run. */
  onPreview: (col: string | null) => void = () => {};

  constructor(private readonly editor: monaco.editor.IStandaloneCodeEditor) {
    this.dom.className = "inspector";
    this.dom.style.display = "none";
    // Delegated so it survives the innerHTML swap on every keystroke.
    this.dom.addEventListener("mouseover", (e) => {
      const col = (e.target as HTMLElement)
        .closest(".insp-row")
        ?.getAttribute("data-col");
      if (col) this.onPreview(col);
    });
    this.dom.addEventListener("mouseleave", () => this.onPreview(null));
    editor.addContentWidget(this);
  }

  getId() {
    return CursorInspector.ID;
  }

  getDomNode() {
    return this.dom;
  }

  getPosition(): monaco.editor.IContentWidgetPosition | null {
    if (!this.position) return null;
    return {
      position: this.position,
      preference: [
        monaco.editor.ContentWidgetPositionPreference.BELOW,
        monaco.editor.ContentWidgetPositionPreference.ABOVE,
      ],
    };
  }

  show(at: monaco.IPosition, html: string) {
    this.dom.innerHTML = html;
    this.dom.style.display = "block";
    this.position = at;
    this.editor.layoutContentWidget(this);
  }

  hide() {
    if (!this.position) return;
    this.position = null;
    this.dom.style.display = "none";
    this.editor.layoutContentWidget(this);
    this.onPreview(null); // drop any preview when the cursor leaves the hole
  }
}

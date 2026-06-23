// infer.ts — the data→schema layer (missing piece (a)). Runs a sample of CSV
// rows and recovers the RICH types schema.ts can express: Key/Email/Currency/
// Categorical plus nullability & cardinality. This is what makes the hole
// feedback worth having — see notes/hazel-statics.md and the seed's type table.
//
// Detectors run most-specific-first; the first that accepts every non-null
// value in the column wins. Everything here is pure (text → FrameType), so the
// editor can re-run it on a data swap without side effects.

import type { ColumnType, ElemType, FrameType } from "./schema";

/** One CSV row, column name → raw cell text (blank cells stay as ""). */
export type Row = Record<string, string>;

const NULL = ""; // a blank cell is a null

/** A column counts as low-cardinality (categorical) if it has few distinct
 *  values AND they actually repeat. Tuned for the demo's ~12-row samples. */
const CATEGORICAL_MAX_DISTINCT = 12;

// --- value-level predicates -------------------------------------------------

const isInt = (v: string): boolean => /^-?\d+$/.test(v);
const isNumeric = (v: string): boolean => /^-?\d+(\.\d+)?$/.test(v);
const isEmail = (v: string): boolean => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const isIsoDate = (v: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isBool = (v: string): boolean =>
  v === "true" || v === "false"; // case-sensitive: pandas/CSV convention

// --- CSV ---------------------------------------------------------------------

/** Minimal CSV: header row + comma-split body. Blank cells stay as "" (null).
 *  No quoted-field handling — the fixtures deliberately avoid commas-in-values. */
export function parseCSV(text: string): Row[] {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(",");
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? NULL]));
  });
}

// --- element-type detectors --------------------------------------------------

/** A detector's verdict on a column. On success it carries the element type plus
 *  the evidence that justified it; on failure the reason, and (when one value is
 *  to blame) the `culprit` index into `values` — the cell that broke the rule.
 *  `inferColumn` reads only `ok`/`elem`; `traceColumn` reads the rest. */
type DetectResult =
  | { ok: true; elem: ElemType; evidence: string }
  | { ok: false; reason: string; culprit?: number };

/** Each detector sees the column name + every NON-NULL value (in row order). */
type Detector = (name: string, values: string[]) => DetectResult;

/** Index of the first value that fails `pred`, or -1 (mirror of `!every`). */
const firstFail = (values: string[], pred: (v: string) => boolean): number =>
  values.findIndex((v) => !pred(v));

const detectKey: Detector = (_name, values) => {
  const bad = firstFail(values, isInt);
  if (bad !== -1)
    return { ok: false, reason: `"${values[bad]}" isn't an integer`, culprit: bad };
  const seen = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    if (seen.has(values[i]))
      return { ok: false, reason: "values repeat — a key must be unique", culprit: i };
    seen.add(values[i]);
  }
  const nums = values.map(Number);
  for (let i = 1; i < nums.length; i++)
    if (nums[i] <= nums[i - 1])
      return { ok: false, reason: "values aren't strictly increasing", culprit: i };
  return {
    ok: true,
    elem: { kind: "key", of: { kind: "int" } },
    evidence: "unique, non-null, strictly increasing",
  };
};

const CURRENCY_NAME = /amount|price|cost|revenue|total|usd|eur|gbp/i;

const detectCurrency: Detector = (name, values) => {
  if (!CURRENCY_NAME.test(name))
    return { ok: false, reason: "name doesn't match amount|price|cost|revenue|total|usd|eur|gbp" };
  const bad = firstFail(values, isNumeric);
  if (bad !== -1)
    return { ok: false, reason: `"${values[bad]}" isn't numeric`, culprit: bad };
  const iso = /eur/i.test(name) ? "EUR" : /gbp/i.test(name) ? "GBP" : "USD";
  const nonNegative = values.every((v) => Number(v) >= 0);
  return {
    ok: true,
    elem: { kind: "currency", iso, nonNegative },
    evidence: `name reads as ${iso} · all numeric · ${nonNegative ? "none negative" : "has negatives"}`,
  };
};

const detectEmail: Detector = (_name, values) => {
  const bad = firstFail(values, isEmail);
  return bad === -1
    ? { ok: true, elem: { kind: "email" }, evidence: `all ${values.length} values match an email pattern` }
    : { ok: false, reason: `"${values[bad]}" isn't an email`, culprit: bad };
};

const detectDate: Detector = (_name, values) => {
  const bad = firstFail(values, isIsoDate);
  return bad === -1
    ? { ok: true, elem: { kind: "date" }, evidence: `all ${values.length} values parse as ISO dates` }
    : { ok: false, reason: `"${values[bad]}" isn't an ISO date (YYYY-MM-DD)`, culprit: bad };
};

const detectBool: Detector = (_name, values) => {
  const bad = firstFail(values, isBool);
  return bad === -1
    ? { ok: true, elem: { kind: "bool" }, evidence: "every value is true or false" }
    : { ok: false, reason: `"${values[bad]}" isn't true/false`, culprit: bad };
};

const detectInt: Detector = (_name, values) => {
  const bad = firstFail(values, isInt);
  return bad === -1
    ? { ok: true, elem: { kind: "int" }, evidence: "every value is a whole number" }
    : { ok: false, reason: `"${values[bad]}" isn't a whole number`, culprit: bad };
};

const detectFloat: Detector = (_name, values) => {
  const bad = firstFail(values, isNumeric);
  return bad === -1
    ? { ok: true, elem: { kind: "float" }, evidence: "every value is numeric" }
    : { ok: false, reason: `"${values[bad]}" isn't numeric`, culprit: bad };
};

const detectCategorical: Detector = (_name, values) => {
  const distinct = new Set(values);
  if (distinct.size > CATEGORICAL_MAX_DISTINCT)
    return {
      ok: false,
      reason: `${distinct.size} distinct values — too many to be categorical (max ${CATEGORICAL_MAX_DISTINCT})`,
    };
  if (distinct.size >= values.length)
    return { ok: false, reason: "every value is distinct — no repetition" };
  return {
    ok: true,
    elem: { kind: "categorical", domain: [...distinct].sort() },
    evidence: `${distinct.size} distinct values, each repeats`,
  };
};

// Most-specific-first. The first detector to accept the column wins; `string`
// is the always-true fallback. The labels (parallel to DETECTORS) name each rung
// of the cascade for the derivation trace.
const DETECTORS: Detector[] = [
  detectKey,
  detectCurrency,
  detectEmail,
  detectDate,
  detectBool,
  detectInt,
  detectFloat,
  detectCategorical,
];
const DETECTOR_LABELS = [
  "Key",
  "Currency",
  "Email",
  "Date",
  "Bool",
  "Int",
  "Float",
  "Categorical",
];

// --- column / frame inference ------------------------------------------------

/** Infer one column's type from its raw cells (blanks = nulls). The cascade runs
 *  most-specific-first; the first detector to accept wins (see `traceColumn` for
 *  the same walk recorded step-by-step). */
export function inferColumn(name: string, cells: string[]): ColumnType {
  const nonNull = cells.filter((v) => v !== NULL);
  let elem: ElemType = { kind: "string" };
  for (const detect of DETECTORS) {
    const r = detect(name, nonNull);
    if (r.ok) {
      elem = r.elem;
      break;
    }
  }

  return {
    kind: "column",
    elem,
    nullable: nonNull.length < cells.length,
    nulls: cells.length - nonNull.length,
    cardinality: new Set(nonNull).size,
    rows: cells.length,
  };
}

// --- derivation trace --------------------------------------------------------
// The same cascade as inferColumn, but recorded: which detector won and why, and
// for each rejection the reason + the cell to blame. This is the explanatory
// twin of inferColumn — the structure inferColumn throws away. Cold path: only
// computed when a column is expanded in the Dataset tab.

/** One rung of the cascade, as shown in the "how?" panel. `highlight` holds the
 *  ORIGINAL row indices to glow on hover (the justifying cells for a winner; the
 *  single breaking cell for a culprit rejection). */
export type DetectorAttempt = {
  name: string;
  verdict: "winner" | "rejected" | "not-reached";
  detail: string; // evidence (winner) or reason (rejected)
  highlight: number[];
  culprit: boolean; // glow red (the breaking cell) vs green (justifying cells)
};

/** The full derivation of one column's type. */
export type Derivation = {
  column: string;
  attempts: DetectorAttempt[]; // cascade order: the 8 detectors + the `string` fallback
  nulls: number[]; // original indices of blank cells (the nullable fact)
  cardinality: number;
  rows: number;
};

export function traceColumn(name: string, cells: string[]): Derivation {
  // Keep the non-null values alongside their original row index, so a detector's
  // culprit (an index into the non-null values) maps back to a cell to highlight.
  const nonNull: string[] = [];
  const nonNullIdx: number[] = [];
  cells.forEach((v, i) => {
    if (v !== NULL) {
      nonNull.push(v);
      nonNullIdx.push(i);
    }
  });

  const attempts: DetectorAttempt[] = [];
  let decided = false;
  DETECTORS.forEach((detect, k) => {
    const label = DETECTOR_LABELS[k];
    if (decided) {
      attempts.push({ name: label, verdict: "not-reached", detail: "", highlight: [], culprit: false });
      return;
    }
    const r = detect(name, nonNull);
    if (r.ok) {
      decided = true;
      attempts.push({ name: label, verdict: "winner", detail: r.evidence, highlight: nonNullIdx, culprit: false });
    } else {
      const highlight = r.culprit === undefined ? [] : [nonNullIdx[r.culprit]];
      attempts.push({ name: label, verdict: "rejected", detail: r.reason, highlight, culprit: r.culprit !== undefined });
    }
  });
  attempts.push(
    decided
      ? { name: "string", verdict: "not-reached", detail: "", highlight: [], culprit: false }
      : { name: "string", verdict: "winner", detail: "no detector matched — treated as free text", highlight: nonNullIdx, culprit: false },
  );

  const nulls: number[] = [];
  cells.forEach((v, i) => {
    if (v === NULL) nulls.push(i);
  });

  return { column: name, attempts, nulls, cardinality: new Set(nonNull).size, rows: cells.length };
}

/** Infer a whole DataFrame schema from parsed rows. Column order = header order. */
export function inferFrame(rows: Row[]): FrameType {
  const columns = new Map<string, ColumnType>();
  const names = rows.length ? Object.keys(rows[0]) : [];
  for (const name of names) {
    columns.set(name, inferColumn(name, rows.map((r) => r[name])));
  }
  return { kind: "frame", columns };
}

/** Convenience: raw CSV text → FrameType. */
export const inferFrameFromCSV = (text: string): FrameType =>
  inferFrame(parseCSV(text));

/** Raw CSV text → schema PLUS the rows it was inferred from. The dynamic half
 *  (eval.ts + the result pane) needs the rows the static half discards. */
export const loadCSV = (text: string): { schema: FrameType; rows: Row[] } => {
  const rows = parseCSV(text);
  return { schema: inferFrame(rows), rows };
};

// infer.ts — the data→schema layer (missing piece (a)). Runs a sample of CSV
// rows and recovers the RICH types schema.ts can express: Key/Email/Currency/
// Categorical plus nullability & cardinality. This is what makes the hole
// feedback worth having — see notes/hazel-statics.md and the seed's type table.
//
// Detectors run as a fixed-priority cascade — refinements tried before their
// generalizations (Key before Int, Currency before Float) — and the first to
// accept the column wins. A column with no non-null values accepts nothing:
// with zero evidence the type is unknown, never a vacuous refinement.
// Everything here is pure (text → FrameType), so the editor can re-run it on a
// data swap without side effects.

import { internal, type ColumnType, type ElemType, type FrameType } from "./schema";

/** One CSV row, column name → raw cell text (blank cells stay as ""). */
export type Row = Record<string, string>;

const NULL = ""; // a blank cell is a null

/** A cell counts as null if it's blank, or the user coerced its exact text to
 *  null (the schema panel's "treat as null" action — value-content-keyed, not
 *  row-keyed, so every cell with that text counts). */
export const isNullCell = (v: string, overrides?: Set<string>): boolean =>
  v === NULL || (overrides?.has(v) ?? false);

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

/** Minimal CSV: header row + body. Double-quoted fields keep their commas ("" is
 *  an escaped quote); blank cells stay as "" (null). Not RFC 4180 — no
 *  multi-line fields. */
export function parseCSV(text: string): Row[] {
  const lines = text.trim().split(/\r?\n/);
  const header = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitLine(line);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? NULL]));
  });
}

function splitLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c !== '"') cur += c;
      else if (line[i + 1] === '"') (cur += '"'), i++;
      else inQuotes = false;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") cells.push(cur), (cur = "");
    else cur += c;
  }
  cells.push(cur);
  return cells;
}

// --- element-type detectors --------------------------------------------------

/** A detector's verdict on a column. On success it carries the element type plus
 *  the evidence that justified it; on failure the reason, and (when one value is
 *  to blame) the `culprit` index into `values` — the cell that broke the rule.
 *  `inferColumn` reads only `ok`/`elem`; `traceColumn` reads the rest. */
type DetectResult =
  | { ok: true; elem: ElemType; evidence: string }
  | { ok: false; reason: string; culprit?: number };

/** Each detector sees the column name, every NON-NULL value (in row order), and
 *  the count of blank cells — so a rule like "a key must be non-null" can judge
 *  the nulls that the values list omits. */
type Detector = (name: string, values: string[], nulls: number) => DetectResult;

/** Index of the first value that fails `pred`, or -1 (mirror of `!every`). */
const firstFail = (values: string[], pred: (v: string) => boolean): number =>
  values.findIndex((v) => !pred(v));

// Deliberately NOT order-sensitive: monotonicity would make the inferred type
// depend on row order, which is meaningless for a DataFrame (the same data
// shuffled must get the same type). Unique + non-null ints is the whole claim.
const detectKey: Detector = (_name, values, nulls) => {
  if (nulls > 0)
    return { ok: false, reason: `${nulls} blank cell${nulls === 1 ? "" : "s"} — a key must be non-null` };
  if (values.length < 2)
    return { ok: false, reason: "too few values to judge uniqueness" };
  const bad = firstFail(values, isInt);
  if (bad !== -1)
    return { ok: false, reason: `"${values[bad]}" isn't an integer`, culprit: bad };
  const seen = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    if (seen.has(values[i]))
      return { ok: false, reason: "values repeat — a key must be unique", culprit: i };
    seen.add(values[i]);
  }
  return {
    ok: true,
    elem: { kind: "key", of: { kind: "int" } },
    evidence: `all ${values.length} values are unique ints, none blank`,
  };
};

const CURRENCY_NAME = /amount|price|cost|revenue|total|usd|eur|gbp/i;

// The one detector that reads the column NAME as well as the values — an
// honest hybrid (values alone can't tell $ from kg). The data still has to
// carry the money shape: all numeric, with at least one decimal value, so a
// count that happens to be named `total_items` stays an int.
const detectCurrency: Detector = (name, values) => {
  if (!CURRENCY_NAME.test(name))
    return { ok: false, reason: "name doesn't match amount|price|cost|revenue|total|usd|eur|gbp" };
  const bad = firstFail(values, isNumeric);
  if (bad !== -1)
    return { ok: false, reason: `"${values[bad]}" isn't numeric`, culprit: bad };
  if (!values.some((v) => v.includes(".")))
    return { ok: false, reason: "whole numbers only — reads as a count, not an amount" };
  const iso = /eur/i.test(name) ? "EUR" : /gbp/i.test(name) ? "GBP" : "USD";
  const nonNegative = values.every((v) => Number(v) >= 0);
  return {
    ok: true,
    elem: { kind: "currency", iso, nonNegative },
    evidence: `name reads as ${iso} · all numeric with cents · ${nonNegative ? "none negative" : "has negatives"}`,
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

// Fixed-priority cascade: refinements before their generalizations (Key ⊂ Int,
// Currency ⊂ Float, Email/Date ⊂ String); where two rungs merely overlap
// (Int vs Categorical), position IS the tie-break. First accept wins; `string`
// is the always-true fallback. The labels (parallel to DETECTORS) name each
// rung of the cascade for the derivation trace.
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

/** Infer one column's type from its raw cells (blanks = nulls). The first
 *  detector in the cascade to accept wins (see `traceColumn` for the same walk
 *  recorded step-by-step). No non-null values at all means no evidence: the
 *  element type is unknown, not a vacuously-satisfied refinement.
 *
 *  `nullOverrides` treats specific string values (e.g. "n/a") as null too — the
 *  user-driven coercion from the schema panel's "treat as null" action. It's
 *  value-content-keyed, not row-keyed: every cell with that exact text counts. */
export function inferColumn(
  name: string,
  cells: string[],
  nullOverrides?: Set<string>,
): ColumnType {
  const nonNull = cells.filter((v) => !isNullCell(v, nullOverrides));
  const nulls = cells.length - nonNull.length;
  let elem: ElemType = internal;
  if (nonNull.length > 0) {
    elem = { kind: "string" };
    for (const detect of DETECTORS) {
      const r = detect(name, nonNull, nulls);
      if (r.ok) {
        elem = r.elem;
        break;
      }
    }
  }

  return {
    kind: "column",
    elem,
    nullable: nulls > 0,
    nulls,
    cardinality: new Set(nonNull).size,
    rows: cells.length,
    nullOverrides,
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

export function traceColumn(
  name: string,
  cells: string[],
  nullOverrides?: Set<string>,
): Derivation {
  // Keep the non-null values alongside their original row index, so a detector's
  // culprit (an index into the non-null values) maps back to a cell to highlight.
  const nonNull: string[] = [];
  const nonNullIdx: number[] = [];
  cells.forEach((v, i) => {
    if (!isNullCell(v, nullOverrides)) {
      nonNull.push(v);
      nonNullIdx.push(i);
    }
  });

  // No non-null values: nothing to judge, so no rung can win. Mirror
  // inferColumn's unknown, with the cascade shown as uniformly rejected.
  if (nonNull.length === 0) {
    return {
      column: name,
      attempts: [...DETECTOR_LABELS, "string"].map((label) => ({
        name: label,
        verdict: "rejected" as const,
        detail: "no non-null values to judge",
        highlight: [],
        culprit: false,
      })),
      nulls: cells.map((_, i) => i),
      cardinality: 0,
      rows: cells.length,
    };
  }

  const attempts: DetectorAttempt[] = [];
  let decided = false;
  DETECTORS.forEach((detect, k) => {
    const label = DETECTOR_LABELS[k];
    if (decided) {
      attempts.push({ name: label, verdict: "not-reached", detail: "", highlight: [], culprit: false });
      return;
    }
    const r = detect(name, nonNull, cells.length - nonNull.length);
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
    if (isNullCell(v, nullOverrides)) nulls.push(i);
  });

  return { column: name, attempts, nulls, cardinality: new Set(nonNull).size, rows: cells.length };
}

/** Infer a whole DataFrame schema from parsed rows. Column order = header order.
 *  `overrides` carries each column's null-value coercions (see `isNullCell`). */
export function inferFrame(
  rows: Row[],
  overrides?: Map<string, Set<string>>,
): FrameType {
  const columns = new Map<string, ColumnType>();
  const names = rows.length ? Object.keys(rows[0]) : [];
  for (const name of names) {
    columns.set(name, inferColumn(name, rows.map((r) => r[name]), overrides?.get(name)));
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

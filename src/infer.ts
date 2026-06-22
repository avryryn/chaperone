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

/** Each detector sees the column name + every NON-NULL value (in row order).
 *  Returns the element type if it accepts the whole column, else null. */
type Detector = (name: string, values: string[]) => ElemType | null;

const detectKey: Detector = (_name, values) => {
  if (!values.every(isInt)) return null;
  const distinct = new Set(values);
  if (distinct.size !== values.length) return null; // must be unique
  const nums = values.map(Number);
  const monotonic = nums.every((n, i) => i === 0 || n > nums[i - 1]);
  return monotonic ? { kind: "key", of: { kind: "int" } } : null;
};

const CURRENCY_NAME = /amount|price|cost|revenue|total|usd|eur|gbp/i;

const detectCurrency: Detector = (name, values) => {
  if (!CURRENCY_NAME.test(name)) return null;
  if (!values.every(isNumeric)) return null;
  const iso = /eur/i.test(name) ? "EUR" : /gbp/i.test(name) ? "GBP" : "USD";
  const nonNegative = values.every((v) => Number(v) >= 0);
  return { kind: "currency", iso, nonNegative };
};

const detectEmail: Detector = (_name, values) =>
  values.every(isEmail) ? { kind: "email" } : null;

const detectDate: Detector = (_name, values) =>
  values.every(isIsoDate) ? { kind: "date" } : null;

const detectBool: Detector = (_name, values) =>
  values.every(isBool) ? { kind: "bool" } : null;

const detectInt: Detector = (_name, values) =>
  values.every(isInt) ? { kind: "int" } : null;

const detectFloat: Detector = (_name, values) =>
  values.every(isNumeric) ? { kind: "float" } : null;

const detectCategorical: Detector = (_name, values) => {
  const distinct = new Set(values);
  const lowCardinality =
    distinct.size <= CATEGORICAL_MAX_DISTINCT && distinct.size < values.length;
  return lowCardinality
    ? { kind: "categorical", domain: [...distinct].sort() }
    : null;
};

// Most-specific-first. The first detector to accept the column wins; `string`
// is the always-true fallback.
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

// --- column / frame inference ------------------------------------------------

/** Infer one column's type from its raw cells (blanks = nulls). */
export function inferColumn(name: string, cells: string[]): ColumnType {
  const nonNull = cells.filter((v) => v !== NULL);
  const elem: ElemType =
    DETECTORS.reduce<ElemType | null>(
      (found, detect) => found ?? detect(name, nonNull),
      null,
    ) ?? { kind: "string" };

  return {
    kind: "column",
    elem,
    nullable: nonNull.length < cells.length,
    nulls: cells.length - nonNull.length,
    cardinality: new Set(nonNull).size,
    rows: cells.length,
  };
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

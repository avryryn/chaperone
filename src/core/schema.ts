// schema.ts — the schema lattice (Chaperone's analog of Hazel's `Typ.t`).
//
// Where Hazel's leaf types come from declared types, ours are INFERRED FROM
// SAMPLE DATA. The richness here (Email/Currency/Categorical/nullability) is
// what makes hole-feedback worth having — see notes/hazel-statics.md.

/** Provenance for the unknown type — mirrors Hazel's `Unknown(SynSwitch | Internal | Hole)`. */
export type Unknown =
  | { kind: "unknown"; prov: "syn-switch" } // "no expectation here" (synthesis position)
  | { kind: "unknown"; prov: "internal" } // tolerant-default filler
  | { kind: "unknown"; prov: "empty-hole" }; // an actual empty hole the user left

/** Element type of a single column, recovered from data. */
export type ElemType =
  | { kind: "int" }
  | { kind: "float" }
  | { kind: "bool" }
  | { kind: "string" }
  | { kind: "date" }
  | { kind: "email" } // string refined: all values match email regex
  | { kind: "currency"; iso: string; nonNegative: boolean }
  | { kind: "categorical"; domain: string[] } // low-cardinality
  | { kind: "key"; of: ElemType } // unique, non-null, monotonic
  | Unknown;

/** A column type = element type + refinements observed in the sample. */
export interface ColumnType {
  kind: "column";
  elem: ElemType;
  nullable: boolean;
  nulls: number; // count of null cells in the sample (for "skips N nulls")
  cardinality: number; // distinct count in the sample
  rows: number; // sample size (for cardinality ratios)
  nullOverrides?: Set<string>; // "treat as null" values, so eval's .sum() skips what inference skipped
}

/** A whole DataFrame schema = ordered named columns. The "context" Γ. */
export interface FrameType {
  kind: "frame";
  columns: Map<string, ColumnType>;
}

/** The type of any hole's expectation. A pandas op expects either a frame, a
 *  specific column-shape, a "column name drawn from the current frame", or
 *  nothing (synthesis). */
export type SchemaType =
  | FrameType
  | ColumnType
  | { kind: "column-name"; from: FrameType } // groupby key, []-access
  | { kind: "numeric-column" } // .sum(), .mean(): expects numeric elem
  | Unknown;

export const synSwitch: Unknown = { kind: "unknown", prov: "syn-switch" };
export const internal: Unknown = { kind: "unknown", prov: "internal" };

export const isUnknown = (t: SchemaType | ElemType): t is Unknown =>
  t.kind === "unknown";

export const isNumericElem = (e: ElemType): boolean =>
  e.kind === "int" ||
  e.kind === "float" ||
  e.kind === "bool" || // sums as a count
  e.kind === "currency" ||
  (e.kind === "key" && isNumericElem(e.of));

// format.ts — render the inferred types as the short labels the seed uses
// (`Currency[USD]`, `Categorical{NA, EU}`, `Key[int]`, a trailing `?` for
// nullable). Shared by the hover, completion, and inspector surfaces so the
// type spelling is identical everywhere.

import type { ElemType, ColumnType, SchemaType } from "./schema";

export function elemLabel(e: ElemType): string {
  switch (e.kind) {
    case "int":
      return "int";
    case "float":
      return "float";
    case "bool":
      return "Bool";
    case "string":
      return "string";
    case "date":
      return "Date";
    case "email":
      return "Email";
    case "currency":
      return `Currency[${e.iso}]${e.nonNegative ? " (≥0)" : ""}`;
    case "categorical":
      return `Categorical{${e.domain.join(", ")}}`;
    case "key":
      return `Key[${elemLabel(e.of)}]`;
    case "unknown":
      return "?";
  }
}

/** A nullable column is suffixed with `?` (so `amount_usd : Currency[USD]?`).
 *  An unknown elem stays a bare `?` — `??` would read as a double question. */
export function columnLabel(c: ColumnType): string {
  if (c.elem.kind === "unknown") return "?";
  return elemLabel(c.elem) + (c.nullable ? "?" : "");
}

export function schemaLabel(t: SchemaType): string {
  switch (t.kind) {
    case "frame":
      return `DataFrame[${[...t.columns.keys()].join(", ")}]`;
    case "column":
      return columnLabel(t);
    case "column-name":
      return "column name";
    case "numeric-column":
      return "numeric column";
    case "unknown":
      return "?";
  }
}

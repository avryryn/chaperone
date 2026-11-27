# §3 Fact Sheet — How Chaperone Derives Types

Source of truth for the writing sample's §3. Facts only, read from `src/core/` on 2026-11-21 (98-test HEAD era). Avery writes the prose. ⚠ = contradicts the LIVE draft or an SoP and must be reconciled.

## 0. The language Chaperone checks (`parse.ts`)
- Statements: `name = expr` or a bare `expr`, one per line. Cells chain: bindings from earlier cells are visible later (`notebook.ts` threads `env` through both walks).
- Expressions (6): `pd.read_csv("file")`, variable, string literal, index `e[arg]`, method call `e.m(args)`, empty hole.
- Methods with typing rules: `groupby`, `sum`, `mean`. Any other method: children are still walked, the result synthesizes the unknown type (no error).
- The scanner is tolerant and never throws. An empty right-hand side parses as a hole.

## 1. Column types from data (`schema.ts`, `infer.ts`)

**Grammar.**
- Element type: `int | float | bool | string | date | email | currency(iso, nonNegative) | categorical(domain) | key(of) | unknown`
- Column type: `{ elem, nullable, nulls, cardinality, rows }`. Nullability and the counts sit beside the element type and aren't part of it.
- Frame type: an ordered map from column name to column type. This is the typing context Γ.
- Expected-type forms (`SchemaType`): a frame, a column, `column-name(from frame)`, `numeric-column`, or unknown.
- Unknown has three provenances, mirroring Hazel's: `syn-switch` (no expectation), `internal` (tolerant filler), `empty-hole`.
- Numeric element types: int, float, bool (sums as a count), currency, and key-of-numeric.

**Cascade** (`DETECTORS`, infer.ts ~l.190). It tries detectors in order and the first to accept wins. If none accept, the type is `string`.
1. **Key:** no blanks, at least 2 values, all integers, all unique. Order-insensitive by design.
2. **Currency:** the name matches `/amount|price|cost|revenue|total|usd|eur|gbp/i`, all values are numeric, and at least one value has a decimal point. `iso` comes from the name (EUR, GBP, else USD). `nonNegative` is true when no value is below 0. This is the only detector that reads the column name.
3. **Email:** every value matches `^[^@\s]+@[^@\s]+\.[^@\s]+$`.
4. **Date:** every value is ISO `YYYY-MM-DD` and parses.
5. **Bool:** every value is exactly `true` or `false` (case-sensitive).
6. **Int:** every value is a whole number.
7. **Float:** every value is numeric.
8. **Categorical:** at most 12 distinct values, and some value repeats.

The ordering rule is that refinements come before the types they refine (Key ⊂ Int, Currency ⊂ Float, Email/Date ⊂ String). Where two detectors merely overlap (Int vs. Categorical), position decides.

**Nulls.**
- A blank cell is null. "Treat as null" adds exact strings to a per-column null set, keyed by value rather than by row, and re-runs inference.
- Detectors see only non-null values, plus the null count.
- **No non-null values means the type is unknown (`internal`), not a refinement that holds vacuously.**

⚠ **There is no sampling.** `inferFrame` runs on every row. The LIVE draft §2.1 says "samples the file's non-null values," which is wrong. The only sampling is the user-controlled row-count truncation in `main.ts` (`sampleSize`).

**Trace** (`traceColumn`). The same cascade, recorded:
- Each detector gets a verdict of `winner`, `rejected` (with a reason, and a culprit cell when one value is to blame) or `not-reached`, plus row indices to highlight. The `string` fallback is listed last.
- inferColumn and traceColumn share one `DETECTORS` list, so the type and its explanation can't disagree. They are two separate functions over the same list, though, not literally one walk.

## 2. Checking a program (`statics.ts`, `info.ts`, `matched.ts`)

**Per-node record** (`InfoExp`, a port of Hazel's `Info.exp`): `ctx` (the frame flowing in), `ana` (the expected type from the parent; `syn-switch` means none), `synType`, `ty`, `marks`, and `dotLabels` (ranked completions).

**The one error rule** (`record`, statics.ts ~l.58): compute `m = meet(ana, syn)`. If `m` is null, add an `expectation-mismatch` mark. Then `ty = m`, falling back to `internal`. This mirrors Hazel's StaticsBase.

**`meet(a, b)` exactly as coded** (matched.ts l.30). It returns a witness type or null:
- If either side is unknown, return the other side. This is gradual consistency.
- `numeric-column` against a column: return the column if its element type is numeric or unknown, else null.
- Column against column: return `a` if the two element *kinds* are equal or either is unknown, else null. Refinements aren't intersected, and Currency against Float gives **null**.
- `column-name` against `column-name`, and frame against frame: return `a`.
- Otherwise: same kind returns `a`, different kinds return null.

The code's own comment says this is "NOT a true lattice glb." It plays meet's role, meaning an error mark appears exactly when it returns null. Recommended wording: a consistency check that returns a witness.

⚠ The LIVE Discussion says "A Currency and a Float meet to a Float." That's wrong twice over. In the code the pair is a mismatch, and returning Float would be a join anyway. No current rule puts a concrete column or a frame in the expected position (every `go` call in statics.ts passes `synSwitch`, `column-name`, or `numeric-column`). So the column-against-column and frame-against-frame cases of `meet`, and the "under a column expectation" branches of the string-literal and index rules, are unreachable today.

**Rules per construct:**
- `pd.read_csv(f)`: synthesizes f's frame type, or unknown if the file isn't loaded.
- `var x`: synthesizes x's type from env. If x isn't bound, the type is unknown and a `free-column` mark is added.
- String literal `"c"`:
  - If the expected type is `numeric-column` or a column, it synthesizes Γ(c), so `meet` checks it.
  - Otherwise it synthesizes `column-name(Γ)`.
  - If c isn't in Γ (and Γ isn't empty), a `free-column` mark is added.
- Hole: synthesizes `syn-switch`. The parent's expected type is what the cursor inspector shows.
- `e[arg]`:
  - The receiver is synthesized.
  - If the parent expects a numeric column or a column, **that expectation is passed down to `arg`**. Otherwise `arg` is checked against `column-name(frame)`.
  - A hole arg gets ranked completions. Under a numeric expectation: currency > float > int > key/bool > non-numeric (measureScore, same as the hint; changed 2026-11-27).
  - The index node itself carries no mismatch mark, because the arg owns the diagnostic. It gets a `not-a-frame` mark when the receiver is known and isn't a frame.
- `e.groupby(k)`:
  - k is checked against `column-name(frame)`. A hole k gets completions ranked by `keyScore`.
  - It synthesizes the receiver frame.
  - A `high-cardinality-key` mark is added if `keyScore(k) < 0`.
- `e.sum()` / `e.mean()`:
  - The receiver is checked against `numeric-column`. **This is where the bidirectional flow happens:** the expectation flows through the index into the column pick.
  - It synthesizes the receiver column.
  - A `nullable-aggregation` mark is added if the receiver column is nullable.
  - On a mismatch, the mark carries a hint, "did you mean X?", naming the most measure-like numeric column (currency 3 > float 2 > int 1).

**`keyScore`** (higher means a better groupby key):
- -1 if the column is a key, or more than 90% of its values are distinct.
- 3 for categorical, 2 for date.
- Otherwise 1 if fewer than 20% of values are distinct, else 0.
- Cardinality is checked before kind, so a date where every value is distinct still scores -1.

**Marks and severity** (`ui/editor.ts` `severityOf`):
- Errors: `expectation-mismatch`, `free-column`, `not-a-frame`.
- Warnings: `nullable-aggregation`, `high-cardinality-key`.

⚠ The UMich SoP says Chaperone "reports an error on the sum" for blanks. In the code it's a **warning**. Make one match the other.

⚠ The email example: the squiggle comes from an **Email column checked against `numeric-column`** on `.sum()`. The LIVE draft's "Currency and Email don't meet" misdescribes it.

## 3. Recomputing on change (`notebook.ts`, `main.ts`, `drift.ts`)
- **Every content change** (`onDidChangeContent`, no debounce) re-parses and re-runs the type walk and the value walk for every cell, in order. It then refreshes the drift banner and the schema panel.
- **Swap or drift.** `diffSchema(before, after)` gives at most one change per column, harder changes first:
  1. removed
  2. type-changed (kind, or a currency's iso or sign)
  3. became-nullable
  4. domain-shrank (categorical lost members)

  It also reports added columns.

  `diffMarks` re-checks the *same* program against the baseline schema and the active one, and returns the nodes that gained marks. `attributeFlip` ties each one to a column and a method, e.g. "amount_usd … → line 7 `.sum()`". The baseline is the original `sales.csv`, so any coercion or truncation of the active file also counts as drift.
- **Schema caching (commit 5b3ce46, 2026-11-22).** `activeData()` caches the inferred schema on (file, row count, coercion version), and the schema panel re-traces only when that key changes. A keystroke re-runs parse, check, eval and the drift diff. Inference and tracing run only when the data changes (swap, truncation, coercion). Before this, each edit re-inferred the frame 4 times when the drift banner was active (3 times on the pristine default file, since `updateDrift` only calls `activeData()` then) and re-traced every column. A swap still re-infers and re-traces every column (about 0.9 s at 100k rows).

## 4. The value walk (`eval.ts`)
- Pure. It returns the last statement's value plus every hole's captured environment.
- Reaching a hole returns `{hole, env}`, where env is the live value in scope (a frame, a grouped frame, …).
- `.sum()` with a hole receiver: one empty (⬚) row per group, keys borrowed from the env.
- Aggregation:
  - Numeric types sum or average non-blank cells, with bool counted as 1/0.
  - ⚠ As of 2026-11-26, `aggregate` (eval.ts:210) skips only empty cells, not values the user marked "treat as null", so a coerced "n/a" gave NaN. Fixed the same day: `aggregate` now uses the shared `isNullCell` with the column's null overrides (test in eval.test.ts).
  - **Non-numeric `.sum()` concatenates strings**, on purpose, to show the pandas behavior. Non-numeric `.mean()` gives null.
- The inspector can preview a hovered candidate column by "filling" the hole and re-running the pipeline (the `fills` map). The result panes downstream update too.
- The type walk and the value walk share one parsed program and one schema, but they are separate functions (`buildInfoMap`, `evalProgram`).

## 5. Latency (bench/latency.ts, re-run after schema caching, commit 5b3ce46 dated 2026-11-22; Node 22 via vite-node on a 2020 13-inch MacBook Pro, Intel Core i5-8257U 1.4 GHz; excludes Monaco/DOM)
Synthetic sales.csv-shaped data, 6 columns, 2% blanks in amount_usd. Medians in ms (p95 in the script output):

| rows | load / swap | check | eval | trace (all cols) | drift | keystroke before cache | keystroke now |
|---|---|---|---|---|---|---|---|
| 12 | 0.1 | 0.1 | 0.0 | 0.1 | 0.1 | 0.6 | 0.3 |
| 1k | 4.9 | 0.1 | 0.9 | 1.6 | 0.1 | 7.9 | 0.6 |
| 10k | 56 | 0.1 | 4.4 | 16 | 0.1 | 88 | 5.1 |
| 100k | 647 | 0.1 | 97 | 244 | 0.1 | 1198 | 105 |

Reading:
- The **type check stays at about 0.1 ms whatever the row count**, because it only touches the schema. Drift diffing is the same.
- A keystroke is now check + eval + drift. Eval is the only part that scales with the data. A keystroke stays under 0.1 s up to 10k rows and is about 0.1 s at 100k (p95 143 ms).
- **Loading or swapping a file still pays for full inference**, about 0.65 s at 100k rows. That's a once-per-swap cost, and sampling would cap it.
- Latency bands: Card, Robertson & Mackinlay CHI 1991 (0.1 s / 1 s / 10 s). For data analysis specifically, Liu & Heer TVCG 2014 found an added 500 ms reduced how much users explored. That's a finding about a difference in latency, **not a threshold**, so don't cite it as one.

## 6. Limits to state in §3 (true in code)
- First detector wins. When several detectors would accept, the disagreement isn't surfaced (Emmanuel #3).
- Refinements (nonNegative, the domain, nullability) are metadata. No typing rule enforces them through an operation, except nullability, which only triggers a warning.
- Currency depends on a list of name substrings.
- Linear scripts only. There are no functions, so there are no holes inside function bodies (Alexander).
- Re-deriving a type on every load throws away earlier evidence. This is the opening for Shepherd.

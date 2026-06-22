<!-- L0: Spec — live result pane: hole-tolerant pandas eval renders the live result table -->
# Live Result Pane — Feature Spec

Companion to [[work/self-adjoint/live-schema-holes]] (the project seed). Same artifact (`~/Codebases/research/chaperone`), next rung: add the **dynamic** half of live programming. Status: **proposed (2026-06-21)**, not built. Origin: thread with Cog on "how do we earn the word *live*."

## The Pitch

Chaperone gives every editor state a *type* (`buildInfoMap` → `InfoMap` in `statics.ts`). This spec adds the missing **dynamic** half: a hole-tolerant evaluator over actual CSV rows + a result pane showing live output with holes as fillable gaps.

**One sentence:**
> The hole's *type* tracks live data; this makes its *value* track it too — the partial pipeline runs on real rows, and you watch the result table fill in as you type.

**Why it matters:** *Type* liveness is a moving squiggle; *value* liveness is moving numbers. The latter is what "live" means.

## Architectural symmetry

`statics.ts` and `eval.ts` are mirror tree walks over the same AST:

| | `statics.ts` | `eval.ts` |
|---|---|---|
| output | `SchemaType` per node | `Value` per statement + hole envs |
| thread | `ana` expectation + `ctx` | `scope: Value` (live data) |
| at hole | no synthesis | `{kind:"hole", env}` + keep going |
| tolerance | → `internal` | → `indet` |
| purity | text→types | rows→values (headless-testable) |

"Static and dynamic meaning for every editor state" = Hazel's thesis ported to free-text pandas.

## The hole-tolerant evaluator (`src/eval.ts`)

Operates on the **raw rows**, not the schema. So `main.ts` must thread rows, not just `FrameType`: store `{ schema: FrameType; rows: Row[] }` per file and pick by the data-source toggle (today it discards rows after `inferFrameFromCSV`). Numeric coercion uses the column's inferred `elem` (`ColumnType` from `schema.ts`).

### Value ADT
```ts
type Row = Record<string, string>;
type Value =
  | { kind: "frame";         rows: Row[]; schema: FrameType }
  | { kind: "grouped";       by: string; groups: Map<string, Row[]>; schema: FrameType }
  | { kind: "column";        name: string; cells: string[]; col: ColumnType }
  | { kind: "grouped-column"; by: string; name: string; perGroup: Map<string, string[]>; col: ColumnType }
  | { kind: "aggregated";    by: string; op: "sum" | "mean"; perGroup: Map<string, number | null> }
  | { kind: "hole";          env: Value }   // ← reached a hole; env = live data in scope (the closure)
  | { kind: "indet" };                       // tolerant default (unknown op, not-a-frame, etc.)
```

### Eval rules (one per op — mirror `goCall`/`goIndex` in `statics.ts`)
- **`load(file)`** → `data.get(file)` as a `frame`; missing → `indet`.
- **`var(name)`** → env lookup (same `env` map statics uses for `df`, `monthly`).
- **`groupby(key)`** on a `frame`:
  - `key` is `str` → partition `rows` by that column's cell → `grouped`.
  - `key` is `hole` → return `{hole, env: frame}` (the closure: "pick a key; here is the live frame"). Result downstream is indeterminate but structure-bearing.
- **`index[arg]`** on a `grouped`/`frame`:
  - `arg` is `str` name → project → `grouped-column` (from grouped) or `column` (from frame).
  - `arg` is `hole` → `{hole, env: <grouped|frame>}`.
- **`sum`/`mean`** on a `grouped-column`/`column`:
  - coerce per `col.elem` via `isNumericElem` (bool → 1/0 count; blank → skip + tally null); aggregate per group → `aggregated`.
  - receiver is a `hole` → `aggregated` whose `perGroup` values are all `null` (renders as ⬚), `env` preserved for the pane.
- **unknown method** → walk children, return `indet` (don't crash — matches statics' tolerance).

### Hole closures
Thread `scope: Value` down the walk (mirror of statics' `ctx`). Each hole returns `{kind:"hole", env: scope}`, where `env` is the live DataFrame at the cursor. Hazel captures *lexical* environment; we capture **live DataFrame** — that's the novelty.

### Entry point
```ts
export function evalProgram(
  program: Program,
  data: Map<string, { schema: FrameType; rows: Row[] }>,
): { last: Value; holeEnvs: Map<number, Value> }
```
Pure. Test with `eval.test.ts`: real sums (`NA → 377.07`), q4-swap nulls, holes yield structure-bearing partials (no throw).

## The result pane (UI)

A persistent panel (bottom or right of the editor — NOT at the cursor; the cursor inspector stays). Reads `evalProgram(...).last`, re-rendered every keystroke and every data swap, in the same `recompute()` already in `main.ts:54`.

### Rendering rules
- **`aggregated`** → two-column table: group key + result (`null` → marked gap `⬚`).
- **`grouped`** → group sizes (`NA: 5 rows · EU: 5 · APAC: 4`).
- **`frame`** → first N rows, sampled.
- **`hole` / `indet`** → render the `env` if present, else "incomplete".

### The holes-as-gaps beat
```
df.groupby("region")[█].sum()

  result (live)            →  after typing  "amount_usd":
  ┌ region │  ⬚         ┐      ┌ region │ amount_usd ┐
  │ NA     │  ⬚         │      │ NA     │   377.07   │
  │ EU     │  ⬚         │      │ EU     │   208.00   │
  │ APAC   │  ⬚         │      │ APAC   │  1342.60   │
  └────────────────────┘      └────────────────────┘
```
The gap fills with **real numbers**, live, before running.

### Two beats this unlocks
1. **Data swap → real numbers move.** Swap `sales.csv` to `sales_q4.csv` and watch aggregates change in the pane — stronger than a moving type squiggle.
2. **Type error + live consequence together.** `customer_email.sum()` shows red squiggle + the actual garbage (concatenated emails) in the pane, side by side, before running.

## Prior art to cite
- **Hazel (POPL 2019)**: hole closures + live context inspector → `eval.ts` + pane. Difference: their env = lexical bindings, ours = live DataFrame.
- **Livelits (PLDI 2021)**: GUI feedback via closures. Difference: we use free text + result table, not embedded livelit.
- Use **forward evaluation around holes** frame (Hazel/Omar). Do NOT mention bidirectional eval (off-axis).

## Scope / non-goals
- Only `load / groupby / index / sum / mean` (not "implement pandas").
- Demo CSVs only (≤14 rows; naive eval is fine).
- Reuse `schema.ts`/`infer.ts` for coercion.
- Pane is read-only (editing = bidirectional eval, off-axis).

## Open questions
- **Pane placement:** bottom dock (like notebook cell) or right rail? Pick for capture impact.
- **Cursor inspector:** upgrade to show live `env` now, or fast-follow? (Spec'd as fast-follow.)
- **Multi-statement:** show last statement or cursor-scoped var? (Probably latter.)
- **Research angle:** "how do people organize code when the live *result* updates as they type?" (Lubin/PACIFIC — use as closing framing.)

## Build plan (phased, like the project itself)
1. **`eval.ts` core + `eval.test.ts`** — headless, prove real sums + the q4-swap nulls + a hole yields a partial. (The enabling piece; no UI.)
2. **Thread rows in `main.ts`** — `{schema, rows}` per file; wire `evalProgram` into `recompute()`.
3. **Result pane render** — aggregated/grouped/frame + the `⬚` gap. The headline element.
4. **Capture** — the swap beat + the email-garbage beat, pane visible. This becomes the [[work/self-adjoint/live-schema-holes]] deliverable for [[personal/entities#Brian Hempel]] → [[personal/entities#Cyrus Omar]].
5. *(fast-follow)* cursor inspector shows live `env` values; completion previews show each candidate's actual result.

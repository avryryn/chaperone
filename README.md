# Chaperone

Live, data-derived schema feedback for a pandas-like method-chain DSL. You write a
short data pipeline; Chaperone infers a **rich type schema from the actual CSV**
(Key / Email / Currency / Categorical, plus nullability and cardinality) and gives
you Hazel-style hole feedback **as you type** — squiggles, a ranked context
inspector, and a live result pane — before anything is run.

The novelty: a hole doesn't just have a *type* expectation, it closes over the
**live DataFrame** in scope. Hover a candidate column in the inspector and the
whole pipeline re-runs with that column filled, updating the result pane before you
finish typing. That's value liveness (moving numbers), not just type liveness.

## The two beats

- **Data-swap.** The app opens on `df = pd.read_csv("orders.csv")` with a revenue and
  a units cell. Change that path to `orders_q4.csv`, the next quarter's export: the
  analysis cells are untouched, `amount_usd` is gone, `amount` and `currency` are new, and some
  quantities read `N/A`. The drift banner names each column change and the line it
  broke. (`sales.csv` → `sales_q4.csv` is the older, smaller version of this demo.)
- **Type error, made concrete.** Type `…["customer_email"].sum()`: a red squiggle
  marks the non-numeric column *and* the result pane shows the actual garbage
  (concatenated emails) at the same time — the static error and its dynamic
  consequence, side by side.

## Run

```sh
npm install
npm run dev     # Vite dev server (the app)
npm test        # Vitest — the headless core (infer / parse / statics / eval / drift)
npm run build   # tsc --noEmit (strict) + vite build
```

## Architecture

Two mirrored walks over the same parsed program, plus the surfaces that render them:

- **infer.ts** — CSV text → `FrameType`. Detectors recover rich element types and
  record cardinality / null counts per column (`schema.ts`).
- **statics.ts** — the *type thread*: walks the program against the schema (Γ),
  producing one `InfoExp` per node (expectation, synthesized type, marks, ranked
  candidates). Op rules and the consistency `meet` live in **matched.ts**.
- **eval.ts** — the *value thread*: the same walk over the live rows, producing a
  `Value` per node. Holes yield a closure over the live DataFrame; aggregations are
  hole-tolerant (`⬚` gaps fill in the instant a column is picked).
- **drift.ts** — diffs schema A vs B and finds which op's check flips pass→fail on a
  data swap (the drift banner).
- **Surfaces** — `editor.ts` (squiggles, hover, completion), `inspector.ts` (the
  ranked cursor context inspector), `result.ts` (the live result pane). `main.ts`
  wires them: every keystroke and every data swap re-parses, re-analyzes, re-evals,
  and refreshes all surfaces.

Stack: TypeScript (strict), Vite, Monaco editor, Vitest. See `notes/` for the
design background.

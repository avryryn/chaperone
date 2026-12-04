# Chaperone

Chaperone is a live editor for a small subset of pandas. Scripts are written in
notebook cells, and every keystroke re-checks and re-runs them against the CSV files
they read. Each column gets a type inferred from its values (Key, Email, Currency,
Categorical, Date, plus nullability and cardinality). Incomplete code still gets
feedback. An empty argument such as `df.groupby()` or `df[]` parses as a hole, as in
the [Hazel editor](https://arxiv.org/abs/1805.00155), and Chaperone reports what the hole expects and which columns fit it.

A hole also has a value. Aggregating over an unfilled column pick shows the real group
keys with empty cells (`⬚`), and the cells fill in once a column is typed. Hovering a
candidate in the inspector re-runs the cell with that column filled in.

## Demo

The app opens on three cells: `df = pd.read_csv("orders.csv")`, revenue by region, and
units sold by region.

- **Data swap.** Change the path in the first cell to `orders_q4.csv`, the next
  quarter's export. The analysis cells stay the same, but `amount_usd` has been
  replaced by `amount` and `currency`, and some quantities read `N/A`. A banner above
  the notebook lists each column change and the cell and operation it broke.
- **Type error with its value.** Type `df["customer_email"].sum()`. The editor marks
  the column as non-numeric, and the cell's result shows what summing strings
  produces: the emails concatenated into one string.
- **Schema panel.** The right-hand panel lists every column of the file the notebook
  reads, with the detectors that accepted or rejected it ("Show reasoning" reveals the
  full list). When one value made a detector fail, the panel offers to treat that
  value as null. Treating `N/A` as null makes `quantity` a nullable Int, and the units
  cell's error becomes a warning about the skipped nulls.
- **Row counter.** The toolbar limits how many rows inference and evaluation see.
  Stepping through rows shows where a column's inferred type changes, and the panel
  logs each change.

The `sales*.csv` files are earlier, smaller demos. To use one, change the path in the
first cell or open the app with `?baseline=sales.csv`. A `cells=` URL parameter
replaces the starting cells; `figures/fig1/capture.mjs` uses it to build the figures.

## Run

```sh
npm install
npm run dev     # Vite dev server
npm test        # Vitest: parse, infer, statics, eval, drift, and the renderers
npm run build   # strict tsc + vite build
npx vite-node bench/latency.ts   # per-phase latency at several row counts
```

`src/test/pandas-oracle.py` re-runs the scripts that `guarantee.test.ts` accepts in
real pandas. It checks that they raise nothing and that every `.sum()` and `.mean()`
returns a numeric type. Usage is in the file's docstring.

## Layout

The core (`src/core/`) has no DOM dependency.

- `parse.ts` is a tolerant parser for the method-chain subset. Incomplete input never
  throws; missing pieces become holes.
- `infer.ts` turns CSV text into a frame type. Each column runs through a cascade of
  detectors, and `traceColumn` records why each detector accepted or rejected it.
  `schema.ts` defines the types.
- `statics.ts` walks a program against the schema and produces one `InfoExp` per node
  (`info.ts`): the expected type, the synthesized type, errors, and ranked column
  candidates. Operation rules and the consistency check `meet` are in `matched.ts`.
- `eval.ts` walks the same program over the rows and produces a value per node. A
  hole evaluates to a function over the frame in scope, so an aggregation shows its
  groups before a column is chosen.
- `drift.ts` compares two schemas and finds which checks go from passing to failing
  when the data changes.

The UI (`src/ui/`) renders those results. `notebook.ts` holds the cells and passes
variable bindings from each cell to the next. `editor.ts` adds squiggles, hover, and
completion to Monaco. `inspector.ts` shows the ranked candidates at a hole,
`result.ts` renders each cell's value, and `drift-banner.ts` and `schema-panel.ts`
render the banner and the column panel. `main.ts` loads the CSVs from `src/data/` and
connects the notebook to the panel, banner, and row counter.

Stack: TypeScript (strict), Vite, Monaco, Vitest. Design notes and the writing sample
are in `notes/`, and its figures are in `figures/`.

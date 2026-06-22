<!-- L0: Toy-project seed — free-text typed holes whose type is inferred from live data (Hazel-for-pandas) -->
# Live Schema Holes — Toy Project Seed

## Current State

Exploratory toy project. Goal: a small demo to send [[personal/entities#Brian Hempel]] as a low-stakes, genuinely-novel artifact and natural on-ramp to a [[personal/entities#Cyrus Omar]] intro. Origin: brainstorm 2026-06-20 after Omar's Hazel talk at Topos.

**The one-sentence pitch (lead with this):**
> Hazel gives incomplete programs static + dynamic meaning, but it requires a *structure editor* and *declared* types. This shows continuous typed-hole feedback on **plain free-text**, where the hole's expected type is **inferred from live upstream data** — the type *is* the runtime schema flowing to that point.

**vs. Hazel:** Both provide expected types at holes. Hazel derives them from declared types in a structure editor. This derives them **from the live data flowing there**, in **plain free-text**.

**Framing decision (2026-06-20):** lead with the *free-text typed holes* / PL-novelty angle (pandas is just the setting). Lubin's reorganization question goes in the *closing* paragraph as "the open question," not the lead. No nodes on screen, no AI, don't headline bidirectional eval (Chugh's legacy theme).

**The demo beat (what the 60-sec capture MUST show):** Step-2 email-into-`.sum()` catch + the data-swap beat. Change the upstream CSV → downstream hole's expected type and warnings update *before* running. That single moment is the entire novelty made visible — a declared schema can't do it.

## Prior art to cite (name these unprompted or look naive to the Omar/Chugh cluster)
- **Hazel / "Live Functional Programming with Typed Holes" (POPL 2019)** — live context inspector = direct ancestor.
- **Livelits / "Filling Typed Holes with Live GUIs" (PLDI 2021)** — DANGER: already lists *tabular data* as a fillable hole type, and **Chugh is co-author**. Differ explicitly: Livelits fills a hole *with* a tabular GUI; you type the hole's *expected schema, inferred from data flowing through it*, in free text. Different mechanism, different direction.
- **F# type providers** — "data becomes types" already exists; your novelty is *liveness over incompleteness*, not typing-from-data itself.

## The worked example (verbatim — starting point for the build)

### The data (note: not just ints and bools)
`sales.csv` — the system *runs* a sample to infer rich types, not just dtypes:

| column | inferred type (live) | why |
|---|---|---|
| `order_id` | `Key[int]` | unique, non-null, monotonic |
| `customer_email` | `Email` | all match email regex |
| `order_date` | `Date` | parses as ISO dates |
| `amount_usd` | `Currency[USD] (≥0)` | float, non-null, never negative |
| `region` | `Categorical{NA, EU, APAC}` | 3 distinct values, low cardinality |
| `is_refunded` | `Bool` | true/false |

Answers the "columns are just ints/bools" worry: once you infer from *data* you recover keys, emails, currencies, categoricals, nullability, ranges. That richness is what makes the hole-feedback worth having.

### What you see as you type (the hole = your cursor)

**Step 1** — typed so far:
```python
df = load("sales.csv")
monthly = df.groupby(█)
```
`█` is the hole. Context inspector at the cursor:
```
┌─ expects: column name ──────────────────────────┐
│ region        Categorical{NA,EU,APAC}  ◀ good key│
│ order_date    Date                     ◀ good key│
│ is_refunded   Bool                               │
│ order_id      Key[int]        ⚠ high cardinality │
│ customer_email Email          ⚠ high cardinality │
└──────────────────────────────────────────────────┘
```
Ranks columns by what `groupby` *means* (categoricals/dates make sense; grouping by a unique key doesn't).

**Step 2** — continue:
```python
monthly = df.groupby("region")[█].sum()
```
Hole's expected type is **"a numeric column"**:
```
┌─ expects: numeric column (for .sum) ────────────┐
│ amount_usd    Currency[USD]   ✓                  │
│ is_refunded   Bool            ✓ (sums as count) │
│ customer_email Email          ✗ not summable     │
│ order_date    Date            ✗ not summable     │
└──────────────────────────────────────────────────┘
```
Type `customer_email` → squiggle **before running anything**:
```python
monthly = df.groupby("region")["customer_email"].sum()
                                ~~~~~~~~~~~~~~~~~
   ✗ .sum() expects a numeric column;
     customer_email : Email   (did you mean amount_usd?)
```
In plain pandas today, that runs, concatenates every email into one giant string per group, and silently gives garbage. Here the type — *derived from the data* — catches it at the cursor.

### The "live" beat (the whole pitch)
The novelty: the type came from the **actual data**, so when the data changes, the hole's expectation changes — live. Everything above could be faked with a declared schema; the liveness cannot.

Swap the file to `sales_q4.csv`, where refunds left some `amount_usd` blank and there's no APAC yet:
```python
monthly = df.groupby("region")["amount_usd"].sum()
                     ~~~~~~~~                ~~~~~~~~~~
   ⚠ region : Categorical{NA, EU}   (APAC gone in this data)
   ⚠ amount_usd : Currency[USD]?  now NULLABLE
     .sum() will skip 12 nulls — intended?
```
Same code, untouched. The feedback moved because the *data* moved.

### The three UI surfaces, named
1. **Context inspector at the cursor** — the boxes above. Hazel's live context inspector, but the "context" is a data-derived schema. *(borrowed idea, new content)*
2. **Pre-run squiggle + hover** — type mismatch shown against the live schema, before execution. *(the felt magic for pandas users)*
3. **Typed completion** — autocomplete ranked by what the *data* supports at that hole, not alphabetically.

## Insights / open questions
- Research question to staple on (Lubin's seed, via PACIFIC): "how do users organize code given live bidirectional/schema feedback?" → turns demo into thesis-shaped artifact. Closing paragraph, not the lead.
- Pair the demo with the planned CVS post (the written framing / Brian on-ramp) — see [[work/self-adjoint/projects#Convoy (prototype)]].
- Watch the scope trap: this is a *distillation* of Convoy's existing kernel (`monacoSchemaFeedback.ts`), not a cold new build. Don't let it fragment CHI + Convoy + Omar effort.
- Separate-surface from [[work/self-adjoint/projects#Convoy (prototype)]] — this is the code-forward, node-free distillation of the kernel.

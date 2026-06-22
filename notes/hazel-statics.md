# Hazel Statics — module & type reference

Notes from reading `github.com/hazelgrove/hazel` (cloned 2026-06-21) — the part that
implements "what type can be inserted here." The relevant code is the **statics**
layer, which is fully decoupled from the tile-based editor. We port the *ideas*, not
the code (Hazel's is welded to its term/tile infrastructure).

## Where the code lives (read smallest-first)

| File | LOC | What it gives you |
|---|---|---|
| `src/language/term/Typ.re` | — | the type ADT + `Unknown` provenance |
| `src/language/statics/TypExpectation.re` | 15 | what a *type position* can expect |
| `src/language/statics/MatchedTyp.re` | 106 | matched-elimination judgments (the per-op rules) |
| `src/language/statics/Info.re` | 395 | **the per-node cursor bundle** |
| `src/language/statics/StaticsBase.re` | ~470 | the syn/ana collapse + consistency-via-`meet` |
| `src/language/statics/Statics.re` | 4307 | the tree walk: `uexp_to_info_map` (line 191) |

Entry points in `Statics.re`: `uexp_to_info_map` (191), `upat_to_info_map` (2708),
`utyp_to_info_map` (3619). Each walks the AST once and returns a map of node id → static info bundle.

## The type ADT (`Typ.re`)

`Typ.t` is an `IdTagged` wrapper around a `term` ADT: `Int | Float | Bool | String |
Arrow | Prod | Sum | List | Var | Rec | Forall | Unknown(provenance) | ...`.

The gradual unknown `?` carries **provenance** so inference can localize conflicts
instead of failing globally:

```
Unknown(Hole(EmptyHole | MultiHole(_) | Invalid(_)))   // from a literal hole
Unknown(SynSwitch)                                       // "we're in synthesis position"
Unknown(Internal)                                        // tolerant-default filler
```

## Non-obvious things the real code does (diverges from the papers)

### 1. There is NO `Mode = Syn | Ana(t)` type — it's collapsed
`StaticsBase.re:279`:
```reason
let syn = Unknown(SynSwitch) |> Typ.temp;
```
Synthesis mode = the expected type set to `Unknown(SynSwitch)`. Every node carries a
single field `ana: Typ.t` ("Parental type expectations", `Info.re:40`), never a
two-case mode. The inspector reads it off in `syn_ana_ok_common` (`StaticsBase.re:331`):
`ana == Unknown(SynSwitch)` → show `Syn(synthesized)`; else → show `Ana{ana, syn, meet}`.

**Lesson for chaperone:** thread ONE expected-type field through the tree walk; use
the unknown/no-info sentinel for "no expectation."

### 2. Consistency `~` is implemented as a lattice `meet`; the squiggle is meet-failure
`StaticsBase.re:284`:
```reason
let fixed_typ = (ctx, ana, elab_syn_ty) =>
  switch (Typ.meet(ctx, ana, elab_syn_ty)) {
  | Some(ty) => ty                                    // consistent → glb type
  | None => is_syn_plus(ana) ? elab_syn_ty : ana      // fall back
  };
```
`expectation_mismatch_mark` (line 351) emits the error mark **exactly when `meet`
returns `None`**. So gradual consistency is a partial meet on the type lattice.

**Lesson for chaperone:** the squiggle test = "can the column's inferred type meet the
hole's expected type? No → red underline."

### 3. The inspector is a field-read, not a separate pass
`uexp_to_info_map` produces the map; the editor looks up the node under the cursor and reads its `Info.exp`. No separate "type checker" vs "inspector."

### 4. Matched judgments are tiny and tolerant (`MatchedTyp.re`)
Each eliminator: `weak_head_normalize` then pattern-match, with a `_tolerant` variant
defaulting to `Unknown(Internal)` so a broken program still yields a type.
```reason
let arrow = (ctx, ty) => switch (term_of(weak_head_normalize(ctx, ty))) {
  | Arrow(in_, out) => Some((in_, out))
  | Unknown(SynSwitch) => Some((Unknown(SynSwitch), Unknown(SynSwitch)))  // propagate
  | _ => None };
```
**Lesson for chaperone:** this is the exact shape of `matched_aggregation` /
`matched_groupby_key` — ~10 lines each.

## `Info.exp` — the record we replicate

The per-node bundle (`Info.re:35`). Fields that matter for chaperone:

| Field | Meaning | Chaperone analog |
|---|---|---|
| `ctx: Ctx.t` | typing context Γ (vars in scope) | the column-schema environment |
| `ana: Typ.t` | parental type expectation (analysis) | the hole's expected schema type |
| `elab_syn_ty: Typ.t` | synthesized type of the elaborated expr | forward schema of this sub-expr |
| `ty: Typ.t` | type after non-empty-hole fixing | resolved schema (post-`meet`) |
| `marks: list(Mark.t)` | statics error marks | squiggles |
| `co_ctx: CoCtx.t` | locally free variables | unbound column refs |
| `dot_labels: list(string)` | available labels in dot-access position | **ranked column completions** |

`dot_labels` is the completion list — directly the "typed completion" UI surface.

## Port surface (the whole thing)

`Info`-equivalent record + a one-pass tree walk + a `meet` function + one matched-rule
per pandas op. A few hundred lines (vs. 4307 in `Statics.re`, which includes unnecessary
sums/modules/polymorphism/labeled-tuples).

Skeleton lives in `../src/` (`schema.ts`, `info.ts`, `matched.ts`).

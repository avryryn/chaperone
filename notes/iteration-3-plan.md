<!-- L0: Chaperone iteration-3 dev plan — the one-week scope (A–F sequenced, spine = A–D). -->
# Chaperone — Iteration 3 Dev Plan

The one-week scope for this repo. Companion to [[work/self-adjoint/live-schema-holes]] (the project seed) and [[work/self-adjoint/live-result-pane]] (the dynamic-half spec). Formalized 2026-06-21 (Avery: "how robust can we get it within a week + the long-term vision"). This iteration is **Rung 1** of the long-term ladder — the full ladder is tracked in Cog memory ([[work/self-adjoint/chaperone-roadmap]]).

## The one-week scope

**Goal of the week:** turn the toy into a *committed, captured, data-sound baseline that plants the drift flag.* Not "handle all of pandas." The week makes the existing novelty undeniable and ships the actual Brian deliverable.

Sequenced (~5 focused days; compress by dropping E first, never the spine):

- **A. Commit + README (day 1, ~1hr).** Repo is 1568 LOC, 31 tests, tsc clean, but **uncommitted / no README** — unsendable and a risk. Non-negotiable first move.
- **B. Finish the dynamic half — real numbers (days 1–2).** Complete `eval.ts` so the result pane shows actual sums (`NA → 377.07`), not just `⬚` gaps. Per [[work/self-adjoint/live-result-pane]] build-plan steps 1–3 (partially done). `eval.test.ts` green. This is *value* liveness — moving numbers, not just a moving squiggle.
- **C. Capture the two beats (day 3) — THE deliverable.** (1) data-swap → numbers move; (2) `customer_email.sum()` → squiggle + the garbage concatenation, side by side. Needs a second CSV (`sales_q4.csv`: refunds blank some `amount_usd`, no APAC). This is the 60-sec capture for [[personal/entities#Brian Hempel]] → [[personal/entities#Cyrus Omar]].
- **D. Sound the judgments (days 2–3, folded in).** Replace/augment `detectCurrency`/`detectKey` heuristics with *visible data-derived stats* — show the cardinality count behind "good key", the null tally behind "nullable". Closes review-gap #2 (the soundness leak Chugh/Omar poke). Defense, but highest-leverage defense.
- **E. Drift headline — schema-diff "what breaks" beat (day 4, the differentiator stretch).** Compute schema for file A vs B, diff, and on swap highlight the op(s) whose check flips pass→fail: *"`amount_usd` was Currency≥0, now nullable → line 3 `.sum()` now warns."* Generalizes the data-swap beat into the drift story; still authoring-time. Built on existing statics + the swap recompute already in `main.ts`. This is the SOP/CVS closer made visible.
- **F. (stretch / fast-follow, NOT week-critical) typy fragment-registry refactor.** Restructure `statics.ts` switch → registry keyed by receiver type, each op `{syn, ana, trans}`. Do this *when op #6 demands it* (merge/filter), not before — a mid-week refactor risks the capture.

**Priority call if the week compresses:** spine (A–D) is the actual Brian deliverable and has been unbuilt longest → it ships no matter what. E is the high-value stretch that ties to the SOP/CVS framing → slips to fast-follow, not the spine. F only when an op forces it.

**Robustness ceiling in a week** = committed + documented + tested, dynamic half complete (real numbers), judgments data-sound not heuristic, drift beat working, 60-sec capture done. **Does NOT mean:** full pandas coverage, multi-file/real-schema ingestion, production deployment, fragment registry migrated.

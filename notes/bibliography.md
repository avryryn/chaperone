<!-- L0: Running bibliography for the LIVE 2026 paper — verified citations only, with sourcing trail -->
# Bibliography — LIVE 2026 paper

Sources actually cited in the paper draft so far, in order of first use. Each entry was checked against a live search (not pulled blind from `notes/more-features.md`, which is unverified WIP brainstorming — see caveat at bottom). Update this file as new citations enter the draft.

## Cited in the draft

**[1] pandera**
Union.ai open-source project. Schema-based dataframe validation (pandas, polars, dask, modin, ibis, pyspark). Schema declared by the user as a class; validated at runtime. Limited mypy integration, but for operations, not per-column semantic types.
- Repo: https://github.com/unionai-oss/pandera
- Docs: https://pandera.readthedocs.io/en/stable/dataframe_schemas.html , https://pandera.readthedocs.io/en/stable/dataframe_models.html
- Used for: intro §2 — declared-schema / runtime-validation contrast.

**[2] strictly_typed_pandas**
Nanne Aben. `DataSet`, a `pd.DataFrame` subclass validating against a caller-supplied schema at construction; schema fixed and declared, not inferred.
- Repo: https://github.com/nanne-aben/strictly_typed_pandas
- README: https://github.com/nanne-aben/strictly_typed_pandas/blob/main/README.rst
- Used for: intro §2 — same contrast as pandera, smaller/more literal example.

**[3] pandas-stubs**
VirtusLab. `.pyi` stub files enabling mypy to type-check pandas method calls. Does not support specifying a DataFrame's column types at all.
- Repo: https://github.com/VirtusLab/pandas-stubs
- Corroborating source: https://towardsdatascience.com/type-hinting-dataframes-for-static-analysis-and-runtime-validation-3dedd2df481d/ (states explicitly: pandas-stubs "does not permit specifying the types of a DataFrame's components")
- Used for: intro §2 — even the closest thing to "static pandas typing" doesn't model columns.

**[4] Tanimoto, "A Perspective on the Evolution of Live Programming"**
LIVE@ICSE 2013 (workshop predecessor to LIVE, so a fitting anchor for this venue). Defines liveness as an editor property (continuous feedback as the program is edited) and gives the levels-of-liveness taxonomy.
- PDF: http://projectsweb.cs.washington.edu/ole/Liveness2013.pdf
- IEEE Xplore: https://ieeexplore.ieee.org/document/6617346/
- Used for: intro §3 — defining "live programming" before introducing Hazel.

**[5] Omar, Voysey, Chugh, Hammer, "Live Functional Programming with Typed Holes"**
Proc. ACM Program. Lang. 3, POPL, Article 14 (Jan. 2019).
- DOI: https://dl.acm.org/doi/abs/10.1145/3290327
- arXiv: https://arxiv.org/abs/1805.00155
- Used for: intro §3 (typed-hole mechanism) and abstract (the porting claim — "Hazel's typed-hole discipline").

**[6] Omar, Voysey, Hilton, Aldrich, Hammer, "Hazelnut: A Bidirectionally Typed Structure Editor Calculus"**
POPL 2017. The structure-editor calculus Hazel itself extends; a hole is a well-typed placeholder, edits checked incrementally.
- DOI: https://dl.acm.org/doi/10.1145/3009837.3009900
- arXiv: https://arxiv.org/abs/1607.04180
- Used for: Related Work — grounding what chaperone's holes inherit from the Hazel lineage (the judgment discipline) vs. what they don't (structure editing itself; chaperone is free-text).

**[7] Syme, Battocchi, Takeda, Malayeri, et al., "Strongly-Typed Language Support for Internet-Scale Information Sources"**
Technical Report MSR-TR-2012-101, Microsoft Research, 2012. F# type providers — the mechanism generating F# static types from schemas/samples of external data sources.
- MSR page: https://www.microsoft.com/en-us/research/publication/f3-0-strongly-typed-language-support-for-internet-scale-information-sources/
- PDF: https://tomasp.net/academic/papers/inforich/inforich-msr.pdf
- Used for: Related Work — the sharpest "isn't this old" threat. Addressed directly: type providers generate a static type once, at compile time, checked by the ordinary F# compiler (same declare-then-check shape as pandera/etc.); chaperone re-derives live, at a hole, on every keystroke and data swap, no compile step.

**[8] Petricek, Guerra, Syme, "Types from Data: Making Structured Data First-Class Citizens in F#"**
PLDI 2016 (Distinguished Paper). The shape-inference algorithm behind F# Data / type providers — unifies primitive types across samples, missing fields become optional, relative type-soundness theorem conditional on future data matching the sampled shape.
- DOI: https://dl.acm.org/doi/10.1145/2908080.2908115
- Used for: Related Work — the concrete mechanics behind the type-providers comparison above; conceded as real precedent for "types from data," distinguished on live/at-a-hole vs. once/ahead-of-time.

**[9] Petricek, Geddes, Sutton, "Wrattler: Reproducible, Live and Polyglot Notebooks"**
USENIX TaPP 2018. Live notebook re-evaluation via a dependency graph over cells; closest existing system to live feedback in a data-oriented notebook.
- USENIX page: https://www.usenix.org/conference/tapp2018/presentation/petricek
- Used for: Related Work — liveness precedent, distinguished because Wrattler's liveness is over a dataflow graph (re-run history), not a typed-hole discipline with an inspectable derivation trace.

**[10a] Lu, Greenman, Krishnamurthi, "Types for Tables: A Language Design Benchmark"**
The Art, Science, and Engineering of Programming, vol. 6, no. 2, article 8 (2022). Sent by Brian Hempel after seeing chaperone (2026-07-16 mention). Introduces B2T2, a benchmark of table operations + error corpus + datasheet format, arguing rich-table-type papers are otherwise incomparable (each picks its own operation subset and its own notion of "type").
- arXiv: https://arxiv.org/abs/2111.10412
- DOI: https://doi.org/10.22152/programming-journal.org/2022/6/8
- Used for: Related Work — the "typing tables richly" line, benchmarked and methodological rather than inferential; distinguished from chaperone on richness-vs-source axis.

**[10b] Rotella, "Dependently Typed Tables"**
Undergraduate honors thesis, Brown University, May 2024 (advised by Robert Y. Lewis, read by Shriram Krishnamurthi). Sent by Brian Hempel alongside [10a]. Implements a tabular-data library in Lean verified against the B2T2 benchmark — column-level dependent-type guarantees, far richer than chaperone's flat element-kind schema, at the cost of a declared (or once-derived) static type in a dependently typed host language.
- PDF: https://cs.brown.edu/media/filer_public/b8/d7/b8d70bb1-9c0e-467f-aec6-aaf42019f169/rotellajoseph.pdf
- Used for: Related Work — paired with [10a]; the concrete realization of B2T2's benchmark in a dependently typed setting.

**[11] Hulsebos, Hu, Bakker, Zgraggen, Satyanarayan, Kraska, Demiralp, Hidalgo, "Sherlock: A Deep Learning Approach to Semantic Data Type Detection"**
KDD 2019. Learned classifier over ~687K labeled columns predicting semantic type (email, currency, city, ...) from column values/statistics.
- DOI: https://dl.acm.org/doi/10.1145/3292500.3330993
- arXiv: https://arxiv.org/abs/1905.10688
- Used for: Related Work — the alternative to a hand-written detector cascade; honest tradeoff named (learned classifier generalizes better but produces no rejected-hypothesis/cell-level trace, unlike chaperone's cascade).

## Not yet verified — candidates from `notes/more-features.md`

Considered for Related Work and deliberately excluded (kept here for future reference, not currently checked against a live source): Livelits (PLDI 2021), Sato (VLDB 2020), PADS (PLDI 2005 / POPL 2006 / SIGMOD 2008 line), Live Pattern Matching with Typed Holes (OOPSLA 2023), Total Type Error Localization and Recovery with Holes (POPL 2024), Statically Contextualizing LLMs with Typed Holes (OOPSLA 2024), Grove (POPL 2025), Dex (ICFP 2021), Static Analysis of Shape in TensorFlow (ECOOP 2020) — mostly Hazel-lineage extensions (pattern matching, error recovery, LLMs, collaborative editing) or tensor-shape typing that don't bear directly on chaperone's core comparison (data-derived types + typed holes for tabular data). Verify before use if a future revision wants to fold any of these in.

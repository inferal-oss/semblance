# rdf-engine

An experiment: an RDF store and SPARQL 1.2 engine in plain WebAssembly, as a
third option next to Oxigraph and N3.js. It is built twice, against one ABI, so
the two can be compared on size and speed:

- `rust/`: Rust, `no_std`, compiled to `wasm32-unknown-unknown`, no wasm-bindgen.
- `wat/`: WebAssembly text, written by hand (plus whatever small macro layer
  lives in `wat/` and counts as part of that engine).

Both implement [ABI.md](ABI.md), RDF Jelly included ([JELLY.md](JELLY.md)). Everything around them is shared: the host
adapter (`host/`), the W3C conformance runner (`conformance/`), and Semblance's
own tests and benchmarks.

## Commands

```bash
rdf-engine/conformance/fetch.sh               # W3C rdf-tests, pinned (gitignored)
npm run engine:build                          # build/rust.wasm, build/wat.wasm + sizes
npm run engine:check -- rust                  # term and store checks against ABI.md
npm run conformance -- --target rust          # or wat, oxigraph, ts (Jelly only); --suite rdf12|semantics|jelly --only <iri part> -v --show
npm run engine:compare                        # size and speed matrix -> results/compare.md
npx tsx rdf-engine/host/compiled-bench.ts rust  # compiled vs interpreted queries -> results/compiled.md
npm run engine:sizes                          # where each build's bytes go, side by side ([file.wasm] [top])
npm run engine:speed                          # WAT at least as fast as Rust (--rounds 3 --margin 0.15)
npx tsx rdf-engine/host/jelly-bench.ts wat     # Jelly: the ontology written and read back, and loaded from Turtle (ms)
npm run conformance -- --target wat --suite sparql11fed  # SERVICE against mock endpoints (host/mock-endpoint.ts)
SEMBLANCE_ENGINE_COMPILE=idle npx tsx rdf-engine/host/compiled-pages.ts wat pages  # whole pages: 0, 2 or idle; pages, warehouse or grid
```

The site compiles queries in idle time on the Rust engine and not on WAT by default (where
each pays, on whole pages: results/compiled.md). Tools › Engine › "Compiled queries"
(`?compile=off|run|idle`) compiles a prepared query on its second run, or in idle time
(`Engine.compileIdle`, called from the store's `maintain`): the queries whose timed
runs say a module pays for itself, the most time first, a bounded number per idle
slice; a module that then runs slower than the interpreter did is dropped.

**Memory.** An instance's WebAssembly memory never shrinks: what `collect` and removals free is
reused inside it, never returned. The store (`host/store.ts`) reports `memoryBytes()`, the memory's
high-water mark, and `liveBytes()`, an estimate of what a fresh instance holding the same quads and
terms would need. `compact()` copies the store into a fresh instance, term by term (so blank nodes
keep their labels, which a Jelly or Turtle load would replace), swaps it in and drops the old one;
the term objects it handed out stay valid, re-tagged with their new ids, and prepared queries are
prepared again as they run. `maintain` compacts when live state is below 0.7 of the memory and the
memory is above 64 MiB (`compaction: { below, floor, interval, quiet }`, `setCompaction`), not within 30 s
of the last swap, only once the store has been quiet for 3 s (fewer than 1024 changes: a page's
figures and clocks write a few, a page that renders writes thousands), never while a fetch or a Jelly
stream is in flight. Memory grows by half (WAT) or a quarter (Rust) at a time, an eighth past
64 MiB, so the slack a grow leaves stays small (#555). The old instance's memory goes when V8 next
collects: Chromium 151 and later do not count WebAssembly memory toward when they collect, so that is
seconds after the swap, not at once: on a quiet page V8's memory reducer frees it some seconds later
(7–8 s in most runs on the site, up to 40 s when a collection had just run), on a busy one the next
major collection does. Nothing a page can do brings it on reliably (buffers
as large, made and dropped, freed it anywhere from 0.1 s to not within 30 s; #555). Compactions
closer together than that would hold several dead copies at once, hence the interval; one started
while a page renders is outrun by its journal and abandoned, and the copy it drops piles up too,
hence the quiet. `footprint()` reports the instances dropped and not yet collected (`dropped`,
`droppedBytes`). On the site after a visit of every page (`test/site-compaction.test.ts`),
the memory goes from 506 to 337 MiB with every quad kept; what is left above live state is the
engines' own growth (WAT grows by half its memory, Rust's size classes keep the blocks of outgrown
vectors).

Idle time compacts **in slices** (`compactStep(budgetMs)`, which `maintain` uses). The quads the
store held when it started are copied a chunk of 1024 at a time until the slice's budget is spent;
the store keeps answering and changing from the old instance meanwhile. Every add and delete made
in the meantime goes into a journal (in old ids: nothing is collected while a compaction is in
flight, so they stay valid), replayed into the copy once it is whole; the swap comes in the step
that finds both done, so it never waits on a change. The swap only switches instances: the term
objects were tagged with their new ids as the copy met them, and a sweep of the term caches in
later slices tags the rest and drops those whose term no quad uses. What the engine changes on its
own cannot be journaled: an update, a Turtle or Jelly load or a Jelly reader abandons the copy (the
store stays as it is), and so does a journal that outgrows the store (`compaction.journal`, 1×
its quads), since starting again would then cost less than catching up. Idle time starts again
after 2 s, doubling with each abandonment up to a minute. `compact()` still runs in one step, and
finishes a compaction in flight (pressure at Critical wants the memory now).

On the site, in slices of 8 ms: 32–35 slices, 260–300 ms of work over about a second, the swap
0.1 ms. A slice overruns its budget by the chunk it started last, 0.1–3.3 ms with the garbage
collections it meets, and by up to 13 ms in the few slices where the new instance's memory grows
(WAT's last step is 150 to 337 MiB); one step on the same store takes 340–460 ms. A change made
while a compaction is in flight costs 0.01–0.03 µs more (0.17–0.20 µs in all), and its replay
0.35–0.42 µs.

## Parity guard

The two builds match one to one, and WAT is at least as fast. The **Engines** workflow
(`.github/workflows/engines.yml`) enforces this on every pull request and push that touches an
engine:

- `test/rdf-engine-parity.test.ts` checks that `results/rust.json` and `wat.json` list the same
  failing tests and the same counts. It also renders the shell on WAT and replays every query it
  ran (with its foci) on a fresh engine of each build holding the same graph, interpreted and
  compiled, and runs every corpus query (`semblanceQueries()`) on its own. Results are compared
  by term. For Jelly, both builds and `src/jelly/` write the same bytes from the same statements,
  read every stream back to the same statements and message ends, and refuse the same cut frames.
- Conformance runs on both builds, and the results must equal the committed ones.
- `engine:speed` alternates `compiled-bench.ts` (median and total per call, interpreted and
  compiled), `compiled-pages.ts` (best page revisits) and `jelly-bench.ts` (the ontology written
  and read as Jelly) between the builds and fails when WAT
  is slower than Rust by more than the margin on any of them.

## Benchmarks

Every benchmark is a matrix of **rust × wat × oxigraph** (N3.js rides along as a
reference: it is what the hybrid store answers pattern matches with).
`npm run engine:compare` measures the stores directly on synthetic data. From
phase 2 on, Semblance's own `npm run bench` gets `rust` and `wat` store kinds
next to `oxigraph` and `hybrid`, so the same scenarios (initial render, toggle,
reorder, add, typing) run on all of them.

`npm run conformance` writes `conformance/results/<target>.json`: pass/fail/skip
counts per suite and every failing test with its reason. These files are
committed, so a regression shows up as a diff. `oxigraph.json` is the baseline;
its failures are Oxigraph's own deviations (it canonicalizes literals such as
`"01"^^xsd:integer`, and scopes graph variables in the older way), not runner bugs.

Suites: `sparql12` (with the SPARQL 1.1 tests it revises), `sparql11` (query and
update, with CSV and TSV results), `sparql11fed`, `sparql10`, `rdf12` (Turtle, N-Triples, N-Quads,
TriG and RDF/XML, canonical N-Triples and N-Quads, with every RDF 1.1 test of these formats, which they
include), `semantics` (simple, RDF and RDFS entailment, RDF 1.1's tests included), and `jelly` (jelly-protobuf's Jelly-RDF suite, vendored
in `conformance/jelly/`: 339 pass and 28 that need generalized RDF are skipped, on
`wat`, `rust` and `ts`, the TypeScript codec). An update test compares the named graphs that exist
afterwards as well as the quads. Expected results are read with Oxigraph as the
reference parser.

**In the host, not in the builds.** Some of what the suites cover is code both builds share, in
`host/`, so it says nothing about either engine's own code: RDF/XML (`rdfxml.ts`, converted to
N-Triples, which the engine loads), canonical N-Triples and N-Quads and CSV and TSV results
(`serialize.ts`), and entailment (`entail.ts`: the engine answers an `ASK`, after rules run as
updates). A page that uses none of them downloads none of them.

**Not covered**: the SPARQL protocol, Graph Store protocol and service description tests, which are about
an HTTP server; the SPARQL 1.1 entailment regimes, of which `host/entail.ts` answers graphs, not
queries; and what the suites leave to the implementation, how a number is written (below).

## Phases

The engines move in lockstep; each phase ends with both passing the same tests.

1. **Terms and store.** Interning, `add`/`remove`/`has`/`match`/`apply`,
   N-Triples and N-Quads `load`. Done when the rdf12 N-Triples and N-Quads tests pass.
2. **Turtle and TriG.** Done when all rdf12 tests pass. A `GraphStore` adapter
   then runs Semblance's function-rule tests on the engine (`sparql: false`),
   and `npm run bench` gets `rust` and `wat` columns.
3. **The SPARQL Semblance uses.** Parser, algebra, prepared queries with `bind`.
   Semblance's SPARQL rules switch from textual `$this` substitution to binding.
   Semblance also restricts one query to several foci (`VALUES ?this { … }`,
   spliced in as text), so the ABI gains binding a variable to a set of terms.
   Done when Semblance's test suite and `npm run bench` run on the engine.
4. **All of SPARQL 1.2.** Query, then Update. Done when the sparql10/11/12
   suites pass. `SERVICE` and `LOAD` have the host fetch (ABI.md, "Optional:
   fetching"; [docs/FETCHING.md](../docs/FETCHING.md)): the W3C federated query
   suite (`sparql11fed`) runs against in-process mock endpoints.
5. **Housekeeping and speed.** `collect`, and whatever the benchmarks point at.

### Where they are

| | Rust | WAT |
|---|---|---|
| 1. Terms and store | done | done |
| 2. Turtle and TriG | done: every rdf12 test | done: every rdf12 test |
| 3. Semblance's SPARQL | done: every Semblance page renders as on Oxigraph, with SPARQL and function rules | done: the same |
| 4. SPARQL 1.2 query and update | done: no W3C failures; 9 tests differ only in number spelling (`results/*.json` has the counts), `SERVICE` (sparql11fed 10/10) and `LOAD` included | done: the same as Rust, test for test |
| 5. Housekeeping and speed | `collect`; size pass (344 to 262 KiB); sessions flat at 17–24 ms/event | `collect`; the fastest store on Semblance's pages |
| Jelly (ABI 3, #433) | Jelly-RDF 1.2 and 1.0/1.1 read, 1.2 written: 339/339; the ontology written in 25 ms, read in 17 | the same, byte for byte: written in 14 ms, read in 13 (Turtle: 28) |

Both engines write numbers as Oxigraph does, which Semblance's output relies
on: decimals without trailing zeros (`"2"`, `"2.5"`), doubles and floats as the
shortest digits that read back, in plain notation (`"10000000"`, `"0.0000001"`,
`"-0"`). A cast to `xsd:string` writes a number, boolean, date, time or
duration in that canonical form (`"1.0"^^xsd:decimal` is `"1"`,
`"0"^^xsd:boolean` is `"false"`). Nine W3C tests have the right values and other spellings; the
runner reports them as `spelling`, apart from real failures, in `results/*.json`:

- `agg-sum-02`, `agg-avg-02`, `agg-err-02`, `plus-1-corrected` and `coalesce01` expect XSD 1.0
  canonical forms (`"2.0"`, `"2.0E-1"`). Writing those would pass them and change the text of every
  number a page computes (`2` would read `2.0`).
- `cast-float` and `cast-double` expect the one value 1 as `"1.0"`, `"1.0E0"` or `"1E0"` depending on
  what was cast, and `cast-decimal` expects a variable it does not touch respelled: no rule that
  writes a number by its value can give these.
- `tsv03` has `1.0E6` in its data and `1.0e6` in its result; literals here keep their lexical form.

Known differences from Oxigraph, where our engines follow the spec:
`REPLACE("a|b", "\\|", "\\\\|")` gives `a\|b` (XPath fn:replace reads `\\` in
the replacement as one backslash; Oxigraph keeps both), `PT1H < P1M` is an
error (XPath orders only durations of one kind; Oxigraph says true), and a
duration times a number, a date plus a dayTimeDuration and a time plus a
duration have values (Oxigraph gives none).
`isNumeric` is true for an integer past 64 bits (`"99999999999999999999"`) and a
decimal with more than 18 fractional digits (`"0.1234567890123456789"`): XSD
sets no limit, and Oxigraph, which keeps them in an `i64` and a decimal of 18
fractional digits, says false (and casts the lexical form as it is). Cast to
`xsd:string`, such a number keeps every digit of its whole part, and a
decimal's fraction is cut at 18 digits (`"0.123456789012345678"`). Rust's decimal has room for
about 20 whole digits, so a longer one cannot be cast there (`wat` writes it).

## Rules for a fair comparison

- Same ABI, same host, same tests. No code is shared between the engines.
- Literals keep their lexical form; no canonicalization.
- Rust: `opt-level = "z"` (as fast as "s" or 3 here, and smallest), LTO, `panic = "abort"`, one codegen unit, stripped.
  Dependencies only when they earn their size; each one is listed here.
  (None so far.)
- Sizes are reported by `npm run engine:build` (raw, gzip, brotli) for the
  artifact as built, with no post-processing.

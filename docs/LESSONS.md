# Lessons

What working on Semblance has taught, as recipes: the symptom, what to do, and where it was learned.
Read this file before starting work (AGENTS.md, "Self-improvement").

- Add an entry when you recover from a time sink (a retry loop, a dead end, a check that let a
  defect through, a brief that came back off-target), in the same pull request as the work.
- Append it at the end of the section it belongs to, not at the end of the file: entries added at
  the end of the file collide when several branches land.
- Fix an entry that turned out wrong; delete one that no longer applies; merge duplicates.
- An entry promoted to a rule says so (`Rule:` and where), and the rule cites the entry. A rule
  names the check that enforces it, or the issue that will build one.

## Orchestration and sessions

- **Committed work that is not pushed is invisible.** The RDF editor's last four commits sat in an
  archived session's worktree while the site showed the older editor.
  - Do: push the branch at every verified commit. Before archiving a session, check its worktree
    for unpushed commits and uncommitted changes.
  - Rule: AGENTS.md, "Push what you commit". Learned in October 2026 (3b51f86).

- **An issue edited from an earlier copy undoes everyone else's edits.** The plan issue (#8) and
  its Coordination table lost other agents' rows to `gh issue edit --body-file` from a stale copy.
  - Do: fetch the body, change it and write it back in one step; then check both edits are there.
  - Rule: AGENTS.md, "Re-read a shared issue right before editing it". Learned on #8.

- **A full suite per pull request saturates the shared machine.** With several agents each running
  everything before merging, the CPU and the test queue stayed full and every run slowed down.
  - Do: a branch runs the tests its change affects; the coordinator runs `npm run test:full` on
    `main` after a batch of merges and files what fails.
  - Rule: AGENTS.md, "Building and testing". Learned in October 2026 (654763c).

- **A worker's brief carries a setup step that holds only on the coordinator's machine.** Briefs
  said to symlink `node_modules` from the main checkout. On 2026-12-08 the main checkout's
  `node_modules` was gone, and every worktree that linked it failed to start a test.
  - Do: `scripts/worktree-setup` in the worktree itself; it installs its own dependencies, builds
    the engines and checks that they and the test runner work.
  - Rule: AGENTS.md, "Working in the repository". Learned on #623.

## Tests and oracles

- **Many test runs at once exhaust the machine's memory, and a plain lock starves older waiters.**
  With eight agents on one lock, short runs kept overtaking a waiting one for half an hour.
  - Do: run tests through `scripts/test-queue.sh` (two runs at a time, first come first served),
    or an ARM lease; never `lockf` the test lock directly.
  - Rule: AGENTS.md, "Building and testing". Learned in October 2026 (9be766c).

- **The full suite no longer fits in one 30-minute run.**
  - Do: `npm run test:full` (fixed shards, each its own queued run, one summary); never batches of
    your own. Refresh `test/timings.json` when files are added or slow down.
  - Learned on #96.

- **A test that times out under a full run usually passes alone.** It still counts: a test that
  passes only on an idle machine fails the next full run.
  - Do: re-run it alone before calling it a failure; if it passes, make it fast enough to pass with
    margin under load, rather than labelling it flaky.
  - Learned on the full runs of October and November 2026.

- **An oracle that normalises hides the defect it should catch.** `view.compare` rounded numbers to
  12 digits, so the maintained SUM's drift from evaluation never showed.
  - Do: compare exactly. Where an oracle must normalise (rounding, canonical lexical forms), say
    so beside it and add a case at the edge the normalisation hides.
  - Learned on #600.

- **Parity proves the two sides agree, not that they are right.** The SPARQL rules and their
  function twins rendered the same English strings in every language, and parity passed.
  - Do: for a rendering that speaks, assert the translated text in `uk` or `ar` on both sides, not
    only that the sides match.
  - Learned on #612.

- **Error paths had no tests, and they held every high-severity engine finding.** A rule, a
  reaction or a build worker that threw left a half-applied tick, a stopped scheduler or a hung build.
  - Do: for code that runs authored rules, reactions, timers or workers, a test makes one throw and
    then checks that a later change leaves the store and the DOM as a fresh mount would.
  - Check: `test/faults.test.ts` (the faults in `test/harness.ts`). Learned on #597, #598, #599, #602.

- **A combination the docs call supported had no test, and was broken.** Server rendering with
  `isolate: 'shadow'` ignored every event.
  - Do: a claim of support in the docs comes with a test of it, in the same change.
  - Check: `test/combinations.test.ts`, over docs/SSR.md's table. Learned on #601.

- **Cost was measured on a store that is no longer the default.** The cost tests ran on Oxigraph
  with counters that miss WAT's read paths, and the only bench record predated WAT.
  - Do: measure cost on the default store, and move the measurement when the default changes.
  - Check: #617. Learned on #617.

- **A sample query is a view, not a check.** The workbench's "Renderings missing a SPARQL or
  function side" sample reported a gap that was not there.
  - Do: trust `test/sparql-coverage.test.ts` for rule 2; read the sample as a pointer.
  - Learned on #618.

- **A queued test run reads the files as they are when it starts, not when it was queued.** A run
  waited half an hour in the queue; meanwhile the worktree switched branches, and it ran the other
  branch's files: new test files missing, failures that looked like the change's.
  - Do: while a run waits or runs, leave the worktree's files alone; set work aside in a commit on
    its own branch only after the run reports.
  - Learned on #624.

- **A budget counted work that was not the party's it bounds, so a change elsewhere spent it.**
  #589 made `l10n:Terms` member-wise (one evaluation per translated node of the ontology, 285); the
  authored graph's evaluation budget counted them, and a runaway authored rule stopped at 300
  rendered nothing. The engine's tests passed: `test/defence.test.ts` was not among the files run.
  - Do: a budget counts only the work of what it bounds (here the authored graph's own rules,
    `SafetyPolicy.trustedRules`), with a test that the rest stays out of it. A change to how rules
    are evaluated (member-wise, bulk, maintained) runs the budget and cost tests too (`defence`,
    `*-budget`, `*-cost`).
  - Learned on #630.

- **A variable the engine binds shared its name with the rules' own.** #610 bound a member-wise rule's
  `$member` as `?member`, which SPARQL reads as the same variable; on WAT and Rust the prepared
  binding reached a sub-select's own unprojected `?member`, and the shape layer's `sh:or` count
  reported every tab (#637). Parity did not catch it: Oxigraph wrote a lone member into the text and
  scoped `VALUES` correctly, and no other rule used the name.
  - Do: what the engine binds goes under a reserved name a rule may not write (`?__member`,
    `MEMBER_VARIABLE`), refused at load; a new binding path gets a test of a rule using the plain
    name in a sub-select, on every engine.
  - Learned on #642.

- **A hang detector counted the browser's throttling as hangs, and each record caused the next.**
  On semblance.dev a page in the background logged a "hang" every second (its timers fired once a
  second) and one of 50 s (once a minute); a page out of view logged long animation frames that
  waited for a rendering and blocked nothing. Each record patched the page, and the patch was blamed
  for the next. The detectors had tests only for a page that was really blocked.
  - Do: measure what a person waits for (how long the page takes to answer a message, a frame's
    `blockingDuration`), not the gaps between the page's own timers; count a monitor's own write and
    patch as its own; test a detector on an idle page shown, hidden and throttled, as well as on a
    blocked one.
  - Check: `test/stall-idle.test.ts`. Learned on #664.
- **A check that falls back to "everything" hides how often it falls back.** The build's page
  graphs gave ten pages (spreadsheet, calendar, dashboard, files, the layout and feedback groups…)
  no index entry at all, because a rule read outside its trace (a diagram's links read untraced, a
  link into a node from another graph). The byte-for-byte check failed and the page quietly
  loaded every graph, which went unnoticed until the memory walk. Adding every untraced read to
  every page instead made the sets a third larger (todo: 90 → 133 graphs).
  - Do: count the fallbacks and look at each one. Try the narrow answer first and the broader one only
    when the narrow one fails the check (`pageGraphs` in `src/node/site.ts`: the traces, then the
    reads the trace missed).
  - Check: `test/page-graphs.test.ts`. Learned on #553.
- **A loop of pages that only awaits promises keeps every store alive.** `test/setup.ts` holds each
  store in a `WeakRef`, and a WeakRef keeps its target until the job that made it ends. A `beforeAll`
  that rendered forty pages awaited nothing but promises, so it was one job: with a GC forced after
  every page, 60 stores were still alive after eight pages, and the worker died at 4 GB. One
  `setTimeout(0)` between pages brought it down to one store.
  - Do: in a test that loops over pages or mounts, await a macrotask (`setTimeout(r, 0)`) between
    iterations. A worker that runs out of heap in such a loop (#548's deferred-graphs) is checked
    for this first.
  - Check: `test/page-graphs.test.ts` (`turn`). Learned on #553.

- **Targeted runs left out the tests that read what a change touched from afar.** Five failures of
  the full suite on main came from merges whose own runs were green: #564 wrote zero-length paths
  inside `EXISTS` that the repository-wide scan (`test/exists-paths.test.ts`) would have named;
  #612 and #614 stepped c:Field and c:Window to versions the change log's fixture had invented, so
  the real steps hid the examples'; #612 named a shape that a class doc prints in four languages;
  #613 gave a column's separator a maximum that `test/size-handles.test.ts` said it had not; #624's
  new docs check named a build output `docs/RELEASING.md` had always mentioned.
  - Do: an edit under `ontology/` also runs the scans that read every file (`exists-paths`, `facts`,
    `versions`; seconds, no engine), and a change to an attribute greps the tests for its name. A
    fixture that invents facts of the ontology (version steps, terms) takes values it never reaches
    (`test/fixtures/changes.ttl` steps 900 to 901).
  - Learned on #670.

- **Two walks of one build differ by more than the change being measured.** Walks of the examples
  ended at 264k to 293k derived triples on the same build, so the JS heap per derived triple moved by
  tens of bytes between runs, and a 20 MiB saving was hard to see in it. Playwright's headless shell
  was also missing here, and its cached Chromium would not start.
  - Do: measure a structure by rebuilding it both ways in the same page after the walk (the
    Maps-and-Sets form and the new one), keeping each and reading the heap after a full GC. Compare
    whole snapshots by constructor only as a check. `scripts/memory-walk.ts --channel chrome` uses the
    installed Chrome; its heap snapshots work on Chrome 159.
  - Learned on #554.
- **A cost that grows with a collection hides in a read that only asks whether something is there.**
  A board's move read six more quads per card in another lane; rule runs, SPARQL rows and writes were
  flat. Grouping the grown `match` reads by call site (a stack key per read, before and after the
  growth) named both sources in one run: a path's guard ("does the board have a `c:item`?") read every
  card to answer yes, and provenance listed every followed card.
  - Do: when a cost case grows in reads alone, wrap `store.match` to count quads by call site before
    and after, and read the difference. An existence test asks a kept count (the engine's step
    counts), never `match(…).length > 0` on a node that can have many values. A warm-up round added
    to a cost test must leave what the measured round passes as it was: a full drag round re-ranked the
    task it drags, and its later rounds passed the 300 tasks the test added, which read as a cost.
  - Learned on #651.

- **An exact cost count moved, and the merge that moved it is one of thirty.** The shell's toggle read
  8 more triples after growth. Bisecting the merges would have taken a build and a queued slow test
  for each one. The cause was #607's template router, walking a parameter left free
  (`?collection ?via <item>`) through the item's change-log history.
  - Do: wrap `store.match` in a scratch test and key each read by its pattern and a few stack frames.
    Diff the measured step before and after growth. One run names the caller, and the history
    names the merge. A query parsed from a template's text has its `iv:parameter`s free: route or
    analyse it per instance, with them put in, or it reaches more than any instance does.
  - Learned on #670.

- **A test that mounted many sites kept every one of them, disposed or not.** `test/deferred-graphs.test.ts`
  ran out of a 4 GB heap: each client it disposed stayed (+180 MiB a cycle). `test/setup.ts` holds
  each store by a WeakRef, and V8 keeps a WeakRef's target alive until the microtask queue drains;
  awaiting promises never drains it, so nothing a test let go was collected before the test ended.
  The same steps in plain Node, without the setup file, freed everything, which hid the cause.
  - Do: in a test that mounts site after site, `await released()` (`test/harness.ts`) after each
    dispose. To measure the heap of a step, take it after a macrotask, and in the runner that runs it.
  - Learned on #548.

- **A view's mismatch with a from-scratch run was put down to rounding; it was an engine error.**
  The maintained `perf:StoreEffect` lacked its `sem:text`: its AVG, kept exactly, has 18 fraction
  digits, which WAT's 64-bit decimals refused to read, and WAT's division and addition overflowed
  on such operands (a wrong digit, a wrong sign). Evaluation alone never fed the engine such a value.
  - Do: read what the strict check says is missing or extra, and replay the steps in a script
    (seconds, not a queued run). A maintained aggregate hands the engine values evaluation never
    makes: test an engine's arithmetic at its precision's edge (`test/rdf-engine-numbers.test.ts`).
  - Learned on #548.

- **A field given to every term grew the most numerous object, which is not a term.** Two id slots
  on the term base class kept term objects out of dictionary mode (16 MiB). The quad class extends
  that base too, so each of 280k quads grew from 36 to 52 bytes. Only a diff of whole snapshots by
  constructor showed it; the structure being changed looked right.
  - Do: before adding a field to a base class, list its subclasses and how many of each a walk
    holds (`scripts/heap-summary.ts a b`, the counts column). Put the fields on the classes that
    need them. Properties added or deleted after construction put an object in dictionary mode:
    give it every field in its constructor. Check with `node --allow-natives-syntax`
    (`%HasFastProperties`) on main and on the branch.
  - Learned on #671.

- **A cache keyed on a tag another store could take lost a list item, on both engine builds.** A list
  dropped an item after its sort key went, on WAT and Rust alike, so it looked like an engine bug.
  The cause was in the host they share. The engine store's `unknown` set (IRIs looked up before any
  quad had them) relied on a term's id tag to say "now held". A term object holds two stores' ids, and
  the from-scratch stores the test built took the slot of the first. The item was still in the engine,
  but `match` no longer found it. Only the third store sharing the term objects showed it.
  - Do: when WAT and Rust fail the same way, suspect `rdf-engine/host/` before the engines. Replay the
    steps in a script, record the pair the engine left out (`linked`, `commit`) and compare
    `store.match` with all terms bound against a match with the last one left open. A cache that
    depends on a term's tag must stay right when another store takes the tag.
  - Check: `test/host-caches.test.ts` ("finds what it holds after other stores take the same term
    objects"), `test/list-sort-key.test.ts`. Learned on #682.

- **"Quiet" meant no change at all, and one run of each nudge looked like a fix.** Idle compaction
  waiting for a store without changes never ran on the site: the pressure effect writes its own
  figures every 2 s. Buffers made to bring V8's collection of a dropped engine instance on freed it
  in 0.1 s in one run and not within 30 s in the next; a single run of each looked conclusive.
  - Do: define quiet by a rate (fewer than a chunk of changes in the window), since a page's own
    monitors write; measure timing that depends on the collector over several runs on a walked page,
    with nothing done as one of the arms, before shipping a workaround.
  - Check: `test/engine-compaction.test.ts` ("only once the store has been quiet"). Learned on #555.

- **A bound on the wall clock failed the full suite on a slice that did 8 ms of work.** The
  site-compaction test bounds each slice of a compaction at 14 ms; in a full run one measured
  116.8 ms, because the loaded machine left its process waiting, while alone it never passed 9 ms.
  - Do: bound the work a step does by its thread's CPU time (`process.threadCpuUsage()`, Node 23.9
    and later), and report the wall clock beside it. Reproduce a load failure by pausing the test's
    worker (`kill -STOP`/`-CONT` on a timer) rather than waiting for a full run.
  - Check: `test/site-compaction.test.ts`. Learned on #670.

- **Thread CPU time still held the VM's pauses, and chasing them through the code moved them.** The
  same bound failed again under load (23 to 55 ms of CPU in one slice). Every step of the slice was
  timed: the pause sat on one call's entry (the swap's `drop`, then the replay's first call), and each
  time that call was split off or warmed, the pause moved to the next one. Major collections (70 to
  115 ms) also landed inside slices. V8's tracing flags (`--cpu-prof`, `--trace-deopt`) made the pause
  vanish, so they could not name it. Hours went on a cause in the code that was not there.
  - Do: before changing code for a timing outlier, warm or move the call it lands on once; if the
    pause moves, it is the VM's, and the check should count outliers (a few allowed, under a cap)
    rather than bound the longest. Show that the counting check still fails a real overrun by
    injecting one (a busy-wait in every slice) before shipping it. Reproduce load with two runs side
    by side through the queue.
  - Check: `test/site-compaction.test.ts` (`PAUSES`, `PAUSE_CAP`). Learned on #694.

- **A test that reached into a private structure broke silently with the structure.** #679 made a
  derived triple's `Ref` hold its terms rather than a quad; the rule-errors test's balance check
  still read `Ref.q` and threw a `TypeError` in a full run, which read as #597's guarantee broken.
  Likewise #687 routed `Runtime.apply` through itself again, which only a test wrapping `apply`
  noticed, and a new `ret:Window` reordered a search test's matches.
  - Do: when a change reshapes an internal structure, grep the tests for its fields (`\.q\b`,
    `as unknown as {`) in the same PR; a public method that hands work on should call the private
    step, not itself, so what wraps it sees one call.
  - Check: `test/fragments.test.ts` ("a change the router passes on is one call"). Learned on #694.

- **A check that read the file system passed or failed with the checkout.** The docs check took a
  path the docs named for missing when it was not on disk, so `packages/react/lib/` failed in every
  worktree that had not built the packages, and `rdf-engine/build/` passed only after
  `scripts/worktree-setup`. #670 reworded the line; the next build output named would have failed
  the same way.
  - Do: a check over the repository asks git what is source and what is built (`git check-ignore`
    for build output, `.gitignore` as the one statement of it) instead of reading what this checkout
    happens to hold; run it in a fresh worktree before shipping it.
  - Check: `test/facts.test.ts`. Learned on #667.

- **The site soak measured an estimate two memory cuts out of date, and the allocator, not the
  heap, made its peak.** In Node the soak's "used" is the engines' WebAssembly memory plus the JS
  heap estimated per triple (`HEAP_ESTIMATE`). That estimate was measured before #554 and #671
  halved a derived triple's bookkeeping, so those cuts could not move the soak at all. Its peak was
  one page whose queries grew the WAT memory from 67 to 136 MiB while 54 MiB was live: freed tables
  sat on size-class lists no other size could use. Growing a block in place at the top looked free
  and made it worse (192 MiB): each new table stayed above the hole the last one left.
  - Do: print what makes a budget's figure (which page, wasm against the estimate's counts) before
    cutting anything, and re-fit `HEAP_ESTIMATE` (`scripts/memory-walk.ts --gc --json` on two walks
    with different shares of derived triples) whenever the JS side changes. For engine memory, list
    the allocator's free lists after the page (a debug export walking them) before changing policy.
  - Check: `test/soak-site.test.ts` prints its peak's page and parts (`SOAK_TRACE=<file>` for each
    step). Learned on #548.

- **A first click on the Reference took 1.2 s however long the visitor waited, and the cause looked
  like loading on demand fetching.** It was not the fetch (the texts arrive in idle time) nor
  rendering (12 rule runs): it was taking 137 graphs into the store inside the click, which no idle
  work did ahead. Anticipation prepared the next pages with the graphs loaded, never their graphs.
  Then idle taking-in read one graph per idle period and took 8.7 s for 1.2 s of work.
  - Do: time a slow click by its parts first, in the page (`PageGraphs` read, take, the rest) and a
    CPU profile of the click alone, before changing what loads when. Measure with
    `scripts/journey.ts` (first clicks after 0, 2 and 10 s, a click-through), headless: a headed
    browser takes the desktop's focus, and a page in someone's own browser runs their extensions. A
    run that disagrees with the others is checked against a fixed piece of work in the page before
    it counts (a busy machine made one run four times slower). Idle work does as much as fits in a
    period, not one item per period.
  - Check: `test/page-graphs.test.ts` ("graphs ahead of need"). Learned on #712.
- **One page's first click stayed slow (~500 ms) with every graph loaded, and preparing more pages
  ahead did not help.** Anticipating every example (`sem:anticipatesNear 30`) left the click as slow,
  since idle time reaches a few pages in the second and a half before a click, and it nearly doubled
  the heap. The rules said where the time went: a CPU profile showed only "rule evaluation", while
  the engine's own figures (`engine.stats.byRule`, the click replayed in Node) put most of it in the
  walkthrough and source below the example, which no one sees before scrolling.
  - Do: for a slow page, replay the click in Node and read `stats.byRule` (runs and ms per rule)
    before changing what is prepared when. What is below the first screen can come after the paint
    (`sem:afterPaint`).
  - Check: `test/shell.test.ts` ("sem:afterPaint"). Learned on #716.
- **A click on one page sometimes stalled past the turn budget ("The page is busy"), only while
  graphs were still coming in.** The page was not in the build's index at all: its table read over
  the whole graph through a query, which the trace does not record, so the page rendered with the
  graphs found differed and the build fell back to "every graph" without a word; the site had also
  declared `ret:needs ret:AllGraphs` on it. A click took in every graph not in yet. Three sections
  were affected, in four languages each, and nothing said so.
  - Do: before profiling a slow click, look the page up in `semblance-graphs.json` (`pages`): one that
    is missing names no graphs. The build now says which pages name none; take that line as a defect
    to explain, and prefer naming what a page reads (a query's patterns, `ReadAudit`'s `wide`) to
    declaring `ret:needs ret:AllGraphs`.
  - Check: `test/page-graphs.test.ts` ("reads over the whole graph"). Learned on #721.
- **The conformance runner reported no failures while it left tests out.** A suite's manifest that nobody
  loaded (CSV and TSV results), a manifest written as a blank node (parsed twice, so its entries hung off a
  node that no longer matched: six tests gone) and whole suites never listed all read as "0 failing".
  - Do: compare the ids of the tests that ran with the ids in the published manifests, not the failures.
    A manifest that lists no tests is an error, and a test left out is a skip with its reason.
  - Check: `rdf-engine/conformance/manifest.ts` throws on a manifest without tests. Learned on #729.

- **A warning does not hold an agent; a failed build does.** Agents ran `semblance check`, fixed what
  it named, and shipped the HTML it did not. In the same app, with a build that refuses it, they
  replaced the HTML without being asked.
  - Do: for a rule that agents must keep, fail the command they treat as done, name the file and line,
    and say what to write instead. Measure with an app that already breaks the rule, not only a new one.
  - Learned on #731.

- **A measure of agents miscounted three times.** It counted a refusal because the agent had searched
  the package's source for the message, and HTML of the app's own twice: a subclass of a component under
  its own slug, and a script that matched `<h2>` to read HTML it was given.
  - Do: read the transcript or the page behind each verdict that is surprising, either way, before it
    goes in a table, and score only runs that ended (`adhere.ts` refuses the others); fix the measure, then score every run again, the earlier ones too.
  - Learned on #731.

- **What a check names is fixed; what it misses is where it goes next.** Told of a stylesheet, an agent
  deleted it and moved its color into a `sty:StyleRule` on a subclass, which the check did not see; others
  put `padding` and `height` in a `sty:Theme`. The round before had counted these runs as clean.
  - Do: before tightening a rule, list every way the recorded runs reach the same end, and refuse them
    together. Ask why they did it: all four of those runs styled the same thing (a strip of marks), which the
    guide had no recipe for. Then measure on a brief the recipe was not written from (`intake`).
  - Learned on #732.

- **Editing a shell script while it runs breaks the run.** `sh` reads a script as it goes: four runs of
  `bench/agents/run.sh` lost their last step to an edit.
  - Do: put the body of a long script in `{ …; exit; }`, which is read whole first, as `run.sh` does now.
  - Learned on #731.

## Ontology and vocabulary

- **The translation check read only Turtle labels.** 45 English literals in SPARQL rules and their
  twins went through rule 7.
  - Do: a framework string is a `c:Phrase`, read by the rule and by the twin's `say()`.
  - Check: the phrase scan (#612). Learned on #612.

- **One term declared in several files drifts.** Terms were declared in up to three files, with
  different comments; shared properties carried one component's narrow `rdfs:domain`.
  - Do: declare a term once; shared properties live in `ontology/components/common.ttl`.
  - Check: the vocabulary test #611 adds. Learned on #611.

- **A component class without a group failed the reference test on `main`.**
  - Do: give every new `c:` component class a `sem:group` (or list it as a part in the test).
  - Rule: AGENTS.md, rule 11. Learned on #203.

- **Accessibility had no check, and the review found three gaps by reading.** The Sheet grid had no
  grid roles, toolbars no arrow keys, the DataGrid separator no `aria-valuemax`.
  - Do: follow the WAI-ARIA pattern for the widget, and test its roles and keys.
  - Check: #625. Learned on #613.

- **A migration's round trip over the ontology failed on queries that meant the same.** `semblance
  migrate` rewrote a whole block of triples to rename one predicate, so the Calendar's rules came back
  reordered, and it respelled a subquery's projected `?this` as `$this`, which the engine substitutes
  with the focus IRI (an invalid query). Data lines were joined the same way.
  - Do: run a new change's migrations over the files it touches, back and forward, and diff the bytes
    (`roundTrip` in `src/migrate/migrate.ts` compares graphs, and literals by text). A predicate that
    only takes another name is now renamed where it is written.
  - Check: `test/migrate.test.ts`, "a rename keyed on the class"; `test/reversibility.test.ts`.
    Learned on #611.

## Packaging and release

- **One fact stated in several places drifted apart.** The engine ABI was 3 in CHANGELOG, 2 in
  AGENTS.md and #8, 4 in the code; docs/IVM.md named a file that no longer existed.
  - Do: state a changing fact once, where the code defines it, and point to it from prose.
  - Check: `test/facts.test.ts`. Learned on #596, #615.

- **The pack check passed what a consumer cannot run.** `semblance build --single` imported a
  devDependency, and `./views`' types promised `addEngine` in Node, where it is not exported.
  - Do: check what runs from the packed tarball, not what the manifest lists.
  - Check: `npm run pack:check` (`scripts/package-graph.ts`). Learned on #605.

- **A command's output was cut at 64 KiB, found only at the release.** `bin/semblance.ts` called
  `process.exit` with stdout still draining into a pipe (asynchronous on macOS); the CLI's tests
  printed a few KiB, so the release commit's larger `changes --json` was the first to lose its end.
  - Do: end a command by setting `process.exitCode` or by waiting for stdout to drain; test output
    larger than a pipe's buffer.
  - Check: `test/migrate.test.ts` ("writes JSON longer than a pipe holds"). Learned on #696.

- **Rejecting the staged placeholders deleted the packages.** For the first publish each name was
  made to exist by staging a `0.0.0-placeholder`; the staged versions were rejected as cleanup before
  the tag, which removed the four packages and their trusted publishers, and the Release run failed
  with a 404. Re-staging and adding the trusted publishers again cost a run and eight more 2FA prompts.
  After the publish, the new tarballs still answered 404 for minutes, and cached 404s failed the
  install check after they had appeared.
  - Do: keep a new package's staged placeholder until its first real version is public, then reject
    it; before the install check, wait for each tarball URL to answer 200 and install with an empty
    npm cache.
  - Check: docs/RELEASING.md, "Set up on npmjs.com" step 3 and "Publishing" step 5 (#702). Learned on #596.

- **The site's own CSS hid what the package lacked.** `demo/chrome.css` set `box-sizing: border-box` and
  the package did not, so every padded component overflowed its place in a consumer's page while the
  site looked right. A stack without a direction ignored its gap, a search field in a column was 224px
  tall, a progress bar without `c:active` was hidden: each taught whoever used the package to write CSS
  over it, and none was visible from inside the repository.
  - Do: look at a component in an empty project with the packed package installed
    (`bench/agents/template/`, pictures with `bench/agents/shot.ts`), written the shortest way its
    description allows, not only in its specimen.
  - Check: `test/package-styles.test.ts`. Learned on #706.

- **Guidance was wrong until it was run.** Two of the guide's first recipes, written from reading the
  ontology, drew nothing: a grid without a sequence, a chart without a maintained view. An agent copied
  the second into its page. A failed run also showed what reading could not: the agent searched the
  guide for "custom component", found the example of other libraries' widgets, and built the page so.
  - Do: render every example a document gives and look for what it should show, not only for no error;
    measure guidance by fresh agents (`bench/agents/README.md`), more than one run each, and read the
    trace of the worst one.
  - Check: `test/guide.test.ts`. Learned on #706.

## Environment

- **A stale engine build fails in odd ways after a rebase.** Engine work changes the ABI; a build
  from before it fails with "engine ABI n, host expects m", or with engine test failures that look
  like real bugs.
  - Do: run `scripts/worktree-setup` (or `npm run engine:build`) after every rebase; never copy
    `rdf-engine/build` from another checkout.
  - Rule: AGENTS.md, "Working in the repository". Learned on PR #172.

- **ARM may refuse to coordinate.** On 2026-12-08 its rollout check failed ("scope directory
  identity changed"), and sessions had no session UUID to give it.
  - Do: fall back to the test queue, as AGENTS.md says, and note it in the handover; don't retry
    the check in a loop.
  - Learned on #618.

- **`scripts/layout-check.ts` found no browser it could run.** The cached Playwright Chromium was
  missing its framework, and Puppeteer's headless shell is laid out differently from the
  `chromium_headless_shell*` folders `scripts/cdp.ts` looks for. With the installed Google Chrome
  (`SEMBLANCE_CHROME`), `--langs` fails: the page refuses `sessionStorage` to the script.
  - Do: `SEMBLANCE_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`, and
    check right to left with `--dir rtl` and the languages with `test/translations.test.ts`; the
    findings print after the measurements, and none means none.
  - Learned on #704.

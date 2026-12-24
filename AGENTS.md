# AGENTS.md

Guidance for AI agents (and people) building Semblance or building with it. Read
[README.md](README.md) for the architecture, [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) and
[docs/COMPONENTS.md](docs/COMPONENTS.md) for how to build, and [DESIGN.md](DESIGN.md) for the
design system. **Read [docs/LESSONS.md](docs/LESSONS.md) before starting**: what earlier work learned
the hard way, and how to avoid it.

## What Semblance is

An interface is an RDF graph. Components, layers, styles, behaviour, navigation, persistence and
validation are ontologies (`ontology/`); the app is instances of their classes wired to its own
vocabulary (the whole site is `demo/app.ttl` plus `demo/gallery/*.ttl`). Rules project the graph
into RDF/HTML, incrementally; a renderer patches it into the DOM, or serializes it as HTML or
text. Interaction becomes RDF events; reactions (`CONSTRUCT` pairs) turn them into one change;
every event is a member of a bounded LDES change log. The host code only mounts projections and
performs the effects of graph state (the address, storage, timers, network capture).

## Ground rules

Each rule names the check that fails when it is broken, or the issue that will build one.

1. **Ontology first.** A new capability is vocabulary plus rules plus shapes plus styles, in
   Turtle, not host code or a special case in TypeScript. If the host must act (a browser API),
   the graph says what and the host effect does it. State is triples. *Check:* review only
   (`release-review`'s ontology brief); whether a finder can check it is #625.
2. **SPARQL first.** Every rendering and reaction has a SPARQL implementation for every modality
   it renders in. A function rule is an escape hatch and a test/performance oracle, never the only
   implementation. If SPARQL cannot express something, add a building block (put the input in the
   graph, a maintained view, an engine feature) rather than a function-only rule.
   *Check:* `test/sparql-coverage.test.ts`.
3. **Parity.** Where both exist, the SPARQL rule and its function twin render byte-identical HTML,
   and a test checks it after every step of an interaction. Parity shows the sides agree, not that
   they are right: test what a rendering says too (LESSONS, #612). *Check:* `expectSameRendering`
   (`test/implementations.ts`) in the `sparql-*` and parity tests.
4. **Identity.** Rules mint IRIs as `<focus>/~<local>`; never blank nodes. Exactly one node per
   component `sem:renders` it. Order siblings with `ord:` (an ambiguous order is an error).
   *Check:* the engine refuses a blank node from a template, the orderer an ambiguous order; one
   renderer per component is #625.
5. **General, not local.** Fix the class of problem in the component, layer or theme, not the
   example where it showed up. When one theme or one example misbehaves, audit all of them.
   *Check:* review only (the generalize-review and component-overlap skills); #625 asks whether
   their finders can become one.
6. **Constant cost.** An interaction costs what it changes, not the size of the app or its
   history. Keep templates attributable to `$this` (bulk evaluation), use `EXISTS` over correlated
   `OPTIONAL`, use member-wise rules (`sem:forEach`) for collections, bound streams with retention
   policies (`ret:`, `docs/RETENTION.md`: data is never dropped, history is bounded with a way back,
   derived state is evicted). *Check:* `test/cost.test.ts`, `test/soak.test.ts` and the other
   `*-cost` tests; on the default store, #617.
7. **Every theme, every width, every language.** Check new UI in all themes (including the
   structural ones: Classic, Tracker, Doodle, Cupertino, Fluent), light and dark, at phone width,
   and in an RTL language. Theme rules sit in a later cascade layer than component rules: a
   theme that redeclares a component's general property (a window's inset) overrides it everywhere.
   Labels come in English, Ukrainian, German and Arabic (`@en`, `@uk`, `@de`, `@ar`). The rule covers
   the chrome: the framework's `c:Phrase`s and the options it shows, and the site's pages, groups,
   example names, specimen titles, shell and inspector (`test/translations.test.ts` lists what is
   missing). A framework string goes in a `c:Phrase` used by both the SPARQL rule and its twin,
   never a literal in the rule. Prose stays in English: specimen help, example intros, walkthroughs,
   the docs and the home page, and the sample content of specimens and examples, since it is written
   around terms of the ontology and changes with them. *Check:* `test/translations.test.ts`
   (labels), the phrase scan (literals in rules and twins, #612); themes, widths and right to left
   in the browser, with `scripts/layout-check.ts --check` for overlap and overflow.
8. **Accessible by construction.** Use the WAI-ARIA pattern for the widget; ARIA relationships by
   minted IRI; keyboard patterns via `key:navigation`; announcements via `ann:announces`.
   *Check:* #625.
9. **Slugs are global.** `sem:slug` becomes `data-sem-c`; two classes with one slug share styles.
   Prefix slugs outside the framework (`"ex-tally"`). *Check:* #625.
10. **New ontology files** go into `ONTOLOGY_FILES` (`src/ontology.ts`) in load order; the dev
    server must be restarted to see a new file (Vite's glob is fixed at start). *Check:* #625.
11. **Every component class has a group.** A new `c:` component class gets a `sem:group` in
    `ontology/components/groups.ttl` (the Reference page lists components by group, and
    `test/reference.test.ts` fails on any left out). A class that is a part, a key binding or a value
    rather than a component of its own is listed among that test's shared or part classes instead.
    *Check:* `test/reference.test.ts`.
12. **A component is findable.** A component an app writes is in the tables of
    [docs/USING.md](docs/USING.md) under what it is for, which gives it a page in the package's guide:
    agents use what they find there, and build by hand what they do not (#706).
    *Check:* `test/guide.test.ts`.
13. **A component's change is recorded.** Every edit under `ontology/` that alters what the
    ontology says about a component is a version step with a stated reason (below, "When a component
    changes"). A consumer's move is written for them: going forward and back returns what was there.
    *Check:* `npm run versions -- --check`, `test/versions.test.ts`, `test/reversibility.test.ts`,
    the Versions workflow.

## When a component changes

`ontology/versions.ttl` holds each component's version and a hash of what the ontology says about
it (its description, its rules, reactions, styles and shapes); `ontology/terms.ttl` lists every
name a consumer states or reads. Both are generated. After any edit under `ontology/`:

```bash
npm run versions -- --check
```

It fails on a hash that does not match, a term that went, a term that came, or a change left
unfinished, and says what to do. `test/versions.test.ts` and the Versions workflow fail the same
way, and the workflow also fails a pull request whose component changed without its version going up.
Every changed component needs one of two decisions, and it is yours to make honestly:

- **A consumer would notice** (a term moved or went, a shape now rejects what it accepted, a
  rendering's output or a term's meaning changed, the cases `docs/RELEASING.md` calls breaking):
  write a change.
  ```bash
  npm run change -- new <slug> --affects c:Button,c:Choice
  ```
  Fill in `ontology/changes/<slug>.ttl`, then `npm run versions -- --bump --change <slug>`.
- **Nothing a consumer would notice** (a refactor, a comment or label, a style that looks the same):
  `npm run versions -- --bump --internal "why"`. A removed or renamed term cannot go this way.

Commit `ontology/versions.ttl`, `ontology/terms.ttl` and the change with the work. On a merge
conflict in the two generated files, take the base branch's and bump again; never edit them by hand.
They and `ontology/changes/` stay out of `ONTOLOGY_FILES`: they are read by the tooling, not loaded.

**Writing a change.** A `chg:Change` (`ontology/layers/change.ttl`) is what happened, for someone who
has only this to go on, a person or an agent:

- `chg:motivation`: why. `chg:substance`: what changed, in full, including what the migrations do not
  express. `chg:forwardGuide` and `chg:backwardGuide`: how to move each way and how to settle by hand
  what the tool reports. `chg:affects`: every component it steps. `chg:retires`: every term it removes
  that no `mig:renames` names.
- `chg:migrations` lists its `mig:Migration`s in order, applied together or not at all. One change is
  usually several migrations, one per component. A change of meaning or behaviour alone has none.
- The text helps judgement. The tools decide: write the change so they can check the move.

**Writing a migration** (`ontology/layers/migration.ttl`), `mig:of` a component `mig:from` a version
`mig:to` the next. **Reversibility comes first:**

- A rename is `mig:renames [ mig:old c:a ; mig:new c:b ]`: it reaches every occurrence and is its own reverse.
- A change of shape is `mig:forward` and `mig:backward`, each a SPARQL Update (`DELETE`/`INSERT WHERE`),
  with `mig:example` Turtle before and after, which `test/reversibility.test.ts` runs in both directions.
  Mint IRIs as `<focus>/~<local>`, as rules do.
- When several terms converge on one, keep which one each instance was: `mig:discriminator`, written by
  `mig:forward` and read by `mig:backward`. Plain renames onto one term are not a migration.
- Only when going back is impossible, say what is lost: `mig:loses`. It is the exception, and it is read
  by whoever goes back. A `mig:forward` with neither `mig:backward` nor `mig:loses` fails the check.
- A retired name is never reused.

## Skills

Project skills live in `.agents/skills/<name>/SKILL.md` (linked from `.claude/skills/` for Claude
Code and `.codex/skills/` for Codex; read the file directly if your tool does not load skills):

- **generalize-review** - review components and layers for properties, styles, rules and behaviour
  that are not specific to them, report where each belongs, or move them into a shared vocabulary or
  layer across ontology, rules, theme, examples, walkthroughs, docs and tests. Its finder:
  `npx tsx .agents/skills/generalize-review/scripts/candidates.ts --demo [focus …]`.
- **component-overlap** - find overlap and duplication between components (same-job components,
  SPARQL rules and function twins copied wholly or in part, style blocks copied across components
  and themes, repeated reactions, shapes and tests), report it, or refactor it (merge, subclass,
  compose, building block, mixin, shared style) with SPARQL/function parity and every theme. The
  horizontal sibling of generalize-review. Its finder:
  `npx tsx .agents/skills/component-overlap/scripts/overlap.ts --demo [focus …]`.
- **plan-coordinator** - be the plan coordinator: read the plan issues (#8, #9) and open issues,
  survey the worktrees, branches and PRs earlier agents left, and hand each piece (partially done
  first) to a worker in its own worktree (a session in Claude Code, a task in Codex); file new
  issues, link them from the plan and start workers for them when asked; consolidate the lessons.
- **release-review** - review the whole repository before a minor release: five read-only area
  reviews, the top findings verified in the code, then filed as issues under a tracker.

## Building and testing

```bash
scripts/worktree-setup # dependencies, engines and layout solver built and checked (also after a rebase)
npm run engine:build   # Semblance's own SPARQL engines (WAT and Rust) into rdf-engine/build/
npm run dev            # the site, http://localhost:5173
npm test               # the given files (queued, when ARM is not available; see below)
npm run test:full      # the full suite, in queued shards, with one summary
npx tsc --noEmit       # typecheck
npm run pack:check     # the npm packages as a consumer gets them (docs/RELEASING.md)
```

- **Heavy work goes through ARM when it is available.** [ARM](https://getarm.org) (Agent Resource
  Manager) admits work by the machine's live CPU and memory headroom, across every agent and tool.
  If it is installed and `arm rollout check --cwd . --adapter <codex|claude|generic> --session
  <your session UUID> --json` lets you coordinate (identify and acknowledge as your ARM
  instructions say), run tests, engine builds and other resource-intensive commands under an ARM
  lease, waiting for capacity instead of working around a refusal:
  `arm run --agent <contact> --cpu 2 --memory 4GiB --ttl 30m --wait --quiet --reason "<what>" -- npx vitest run --maxWorkers=2 <files>`;
  the full suite with `--cpu 6 --memory 10GiB --ttl 90m … -- npm run test:full` (its shards still
  pass through the queue below). Read `arm log <run>` when a quiet run fails.
- **Only when ARM is not available, tests go through the queue**, and tell the operator that
  installing ARM (<https://getarm.org>) would let agents share the machine by its real capacity.
  **The queue: at most two vitest runs at a time, machine-wide, first come first
  served, each with at most 2 workers (the queue lowers a larger `--maxWorkers`)** (LESSONS: memory,
  starved waiters). Without ARM, always run tests as
  `scripts/test-queue.sh npx vitest run --maxWorkers=2 <files>` (`npm test` does this), in the
  foreground. Never call `lockf` on the test lock directly: it jumps the queue. A run that
  holds its slot longer than 30 minutes is stopped (`SEMBLANCE_RUN_LIMIT`), so keep runs to the
  affected files.
- **A branch or PR runs targeted tests only**: the files its change affects (the components,
  layers and examples it touches, their parity and cost tests), then it merges. It does **not** run
  the full suite. **The full suite runs on `main` after a batch of merges**, once, by whoever
  coordinates the plan; the failures it finds are filed and fixed as issues (LESSONS: per-PR full
  runs saturated the machine).
- **The full suite is `npm run test:full`**, never one `npm test` of everything (it no longer fits
  in 30 minutes) and never batches of your own. It runs fixed shards (soak and shell alone, the
  rest packed by the per-file times in `test/timings.json`), each its own queued run, at most two
  in the queue at a time, and prints one summary: the failing tests, any shard the queue stopped at
  its limit, and a non-zero exit on either. Logs per shard are in `.test-full/`. `--list` shows the
  shards, `--only=<shard,…>` re-runs some of them. When files are added or grow slower, refresh the
  times with `npm run test:full -- --update-timings` and commit `test/timings.json`.
- A test that times out under a full run is re-run alone before it counts as a failure.
- **UI is made by Semblance, not hand-built DOM.** `npm run check:unmanaged` (`scripts/unmanaged-check.ts`,
  [docs/UNMANAGED.md](docs/UNMANAGED.md)) visits every page of the site in a headless Chromium, with a
  few interactive states, and fails on a visible element no rendering made (host code, a third party, of
  unknown origin) and on a stale exception. The "Made by Semblance" workflow runs it on a production
  build for every PR touching `src/`, `ontology/` or `demo/`; locally it uses a dev server (`--pages
  /,/docs/` for some pages, `--build` for the CI run). A failure names the page, the element, why, and
  the nearest component Semblance made: make it a rendering of that (rules 1 and 2). Only if it must stay
  as it is, add a `um:Exception` to `demo/app.ttl` with `um:selector` or `um:slot`, `um:because` (why)
  and `um:issue` (the issue that removes it). Hosted components, islands, sandboxes and embedded media
  are allowed by kind. In tests, `notMadeBySemblance(root)` (`test/harness.ts`) lists the same findings.
- The default store is Semblance's WASM engine (`wat`) with SPARQL rules preferred. A new query
  shape can be checked quickly with `npx tsx rdf-engine/host/parse-check.ts wat` and
  `test/rdf-engine.test.ts`. `rdf-engine/` is developed in its own session and branch; report
  engine gaps there rather than working around them silently.
- Drive features through events in tests (linkedom; `test/harness.ts`), as a person would, and
  assert both the DOM and the graph.
- **Error paths are tested.** Code that runs authored rules, reactions, timers or workers gets a
  case in `test/faults.test.ts` (the faults are in `test/harness.ts`): after the fault and a later
  change, the page is what it is without the fault (LESSONS).
- **A combination the docs call supported has a test.** `mount()` options with and without server
  rendering are the table in docs/SSR.md, "Supported combinations", which
  `test/combinations.test.ts` runs row by row; a new claim is a new row.
- **What a consumer installs runs.** `npm run pack:check` fails a packed module that imports
  what its manifest does not provide, and declarations that promise what an export's JavaScript does
  not export under some condition.
- Check visual work in the browser (`npm run dev`), not only in tests.

## Working in the repository

- **Every request beyond the very trivial gets an issue.** When a feature, change or fix is asked for
  (anything more than a one-line tweak), file a GitHub issue in `inferal-oss/semblance` with what is
  wanted and a task list (`- [ ]`), and add it, linked, to the plan issue it belongs to: the Plan
  (#8) for the framework, site and examples; the engine tracker (#9) for `rdf-engine/`. Tick its
  boxes as the work lands on `main`, and close it when it is pushed. Work in progress that has no
  issue is invisible to the next person - or agent - who picks it up.
- **Write on GitHub in the project's voice.** Issues, comments, PRs and commits go out under the
  maintainer's own account, so they never speak of "the user", "the operator" or "I was asked",
  and never narrate the chat they came from. State the need, the decision or the gate itself:
  "Wanted: …", "Decided: no Rust port; the probes get faster instead (#137)", "Implementation waits
  for design approval", "Merges after review in the browser". Write it as a maintainer would in their
  own tracker: plain, direct, about the software.
- **Finish an issue by shipping it.** A small issue done in the shared checkout: commit, run the
  affected tests, push `main`, tick and close the issue. A larger one (a subagent's branch, several
  commits, anything a reviewer should see as a whole): push its branch and open a pull request
  against `main` that says `Closes #<issue>`, with what changed, the design and the test results;
  merge it once the affected tests pass (the full suite runs on `main` after a batch of merges).
- Several agents often work at once. Do non-trivial work in your own git worktree
  (`git worktree add <dir> HEAD`, then `scripts/worktree-setup` in it), and rebase onto `main`
  before committing. Never symlink `node_modules` or copy `rdf-engine/build` from another checkout.
  **After every rebase, run `scripts/worktree-setup` again**: engine work changes the engines' ABI
  (`ABI_VERSION` in `rdf-engine/host/engine.ts`, described in `rdf-engine/ABI.md`), and a stale
  build fails with "engine ABI n, host expects m" or odd engine test failures (LESSONS).
- In a shared checkout, stage only your own hunks (`git add -p`, or `git apply --cached` of your
  patch); never `git add -A` / `git commit -a`.
- Commit at every verified step (typecheck and the relevant tests green) with a message that says
  what changed and why. Push `main` to `origin` (github.com/inferal-oss/semblance) when the
  affected tests pass; GitHub Pages deploys the site from `main` to <https://semblance.dev>.
- **Push what you commit.** Push your branch at every verified commit, not only when opening a PR.
  A worktree's local commits are invisible to everyone else, and lost to the plan when its session
  ends or is archived (LESSONS).
- **Re-read a shared issue right before editing it.** The plan issues (#8, #9) and their tables are
  edited by several agents at once; `gh issue edit --body-file` from a copy read earlier undoes their
  edits. Fetch the body, change it, and write it back in one step; check afterwards that your change
  and theirs are both there.
- **Gates are the maintainer's.** Don't merge past a failing review gate (an approvals check), a "stays unmerged until …" condition, or a design-approval wait without the
  maintainer's go-ahead. When a permission check blocks a merge, a force-push or another action,
  stop and ask the maintainer in the same session; another agent never does it in your place.
- Licence: `MIT OR Apache-2.0`. The npm packages are `@semblance-dev/semblance`,
  `@semblance-dev/semblance-react`, `@semblance-dev/rdf-engine-wat` and `@semblance-dev/rdf-engine-rust`
  (`docs/RELEASING.md`).

## Self-improvement

- **Record the recovery.** When you recover from a time sink (retries of one approach, a dead end,
  a check that let a defect through, a brief that came back off-target), add an entry to
  [docs/LESSONS.md](docs/LESSONS.md) in the same pull request: the symptom, "Do:", "Learned on #N",
  at the end of its section. A situation an entry covers is handled its way, or the entry is fixed.
- **Every PR description and closing comment answers: what would have made this faster?** A
  non-trivial answer is a lesson.
- **No follow-up without an issue.** Every follow-up named in a PR, a handover or a closing comment
  (a deferred finding, a "later", a known limitation) links its issue, new or existing.
- **Promotion: lesson → rule → check.** A lesson that recurred, or lost hours once, and gives a
  short checkable rule becomes a rule here, a few at a time, citing its entries; the entries then
  point at it. A rule without a check drifts, so a promoted rule names the test or lint that
  enforces it, or the issue that will build one. When a rule would bind every change and it is
  unclear whether it should, ask on an issue instead of promoting it. The coordinator promotes,
  prunes and merges lessons after each batch's full-suite run (the plan-coordinator skill).
- **State a changing fact once**, where the code defines it, and point to it (LESSONS: the ABI
  drifted in four places). *Check:* `test/facts.test.ts` (the changelog's ABI, paths, links and
  `npm run` scripts the Markdown names).

## Map

| path | what |
|---|---|
| `ontology/core.ttl` | rules, renderings, strata, layers |
| `ontology/components/` | component vocabularies, renderings, reactions |
| `ontology/layers/` | modality, style, position, a11y, behaviour, validation, keyboard, l10n, navigation, persistence, … |
| `ontology/shapes/` | SHACL shapes of components |
| `ontology/theme/` | tokens, component styles, themes |
| `src/engine/` | the incremental, stratified rule engine |
| `src/render/` | HtmlIndex, ordering, DOM patcher, HTML / text serializers |
| `src/behaviour/` | event bus, reactions, scheduler, clock |
| `src/view/` | maintained views (IVM, `docs/IVM.md`) |
| `src/components/`, `src/layers/` | function twins and reaction functions |
| `src/web/`, `src/node/` | store loading per platform; `mount`; taking over server-rendered HTML (`src/web/takeover.ts`) |
| `src/server/`, `semblance.config.ts` | server-side rendering (`docs/SSR.md`): `renderToString`, documents, sites, a warm runtime per request (`warm.ts`); the static build and the request handler are in `src/node/site.ts`, the Vite plugin in `src/node/vite.ts`, the CLI in `bin/`; Cloudflare Workers in `docs/WORKERS.md`, `examples/workers/` |
| `src/subset.ts` | the part of the ontology an app uses, shipped in place of the whole (`docs/SUBSET.md`) |
| `src/jelly/` | RDF Jelly, binary and streaming: the TypeScript codec, and Jelly for stores without an engine (`docs/JELLY.md`; the engines' own are in `rdf-engine/`, `JELLY.md`) |
| `src/sandbox.ts` | live examples: each in a sandbox of its own (host effect) |
| `src/retention/`, `ontology/layers/retention.ttl` | retention: every stream's policies and horizon, offload to IndexedDB and recall, the memory budget and its pressure (`docs/RETENTION.md`) |
| `src/migrate/`, `ontology/changes/`, `ontology/versions.ttl`, `ontology/terms.ttl` | versions and their check, changes, `semblance migrate` (`docs/MIGRATIONS.md`); `src/retired.ts` is what a page does with a retired term |
| `src/changes/`, `ontology/components/changes.ttl`, `demo/gallery/_changes.ttl` | the change log from the change files, the release tags and the versions' history (`records.ts`), shown at /changes/ and on each Reference entry (History), as Markdown for agents and as Atom |
| `docs/USING.md`, `scripts/gen-guide.ts`, `src/check/` | how to build with Semblance, shipped in the package as `guide/` (a page per component, from the ontology and the gallery); `semblance check`, what an app says that has no effect or that a component already does |
| `bench/agents/` | the benchmark of what a fresh agent makes of Semblance: briefs, what each needs, the score |
| `src/safety.ts`, `ontology/layers/safety.ttl` | safe authoring: what an authored graph may render (`docs/SAFETY.md`) |
| `src/store/` | store adapters (Oxigraph, N3, hybrid); `rdf-engine/` has Semblance's own engines |
| `demo/` | the site (`app.ttl`, `gallery/`, `main.ts` is the host) |
| `examples/hello/` | the Getting started example |
| `test/` | unit, integration, parity, cost and soak tests |
| `docs/LESSONS.md` | what earlier work learned, by topic; read before starting |
| `scripts/worktree-setup`, `scripts/test-queue.sh`, `scripts/test-full.ts` | a worktree made ready to work in; the machine-wide test queue; the full suite in shards |
| `scripts/build-package.ts`, `scripts/pack-check.ts`, `scripts/release-version.ts` | the npm packages: JavaScript and declarations into `lib/` from `exports`, the tarball check, one version for all four (`docs/RELEASING.md`, `CHANGELOG.md`) |
| `packages/` | `devtools/` (the Chrome extension, not on npm; `docs/DEVTOOLS.md`), `react/` (`@semblance-dev/semblance-react`), `rdf-engine-wat/` and `rdf-engine-rust/` (the engine builds as packages; the core meets them in `src/store/engines/`) |

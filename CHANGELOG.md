# Changelog

`@semblance-dev/semblance`, `@semblance-dev/semblance-react`, `@semblance-dev/rdf-engine-wat` and
`@semblance-dev/rdf-engine-rust`, released together with one version.
Versions are 0.x: a minor release may break, a patch does not ([docs/RELEASING.md](docs/RELEASING.md)).
Each entry states the engines' ABI version (`rdf-engine/ABI.md`). What changed in each component,
with the migrations to move a project's Turtle across it, is at <https://semblance.dev/changes/>
and from `semblance changes`.

## Unreleased

- Engine stores compact in idle time only once the store has been quiet for 3 s (fewer than 1024
  changes; `compaction.quiet`), so a copy no longer starts while a page renders, to be outrun and
  abandoned, and they compact when live state is below 0.7 of the memory, not half. The memory
  pressure effect carries a compaction in flight on in idle callbacks until it swaps, also after idle
  warming has stopped: a copy that took a slice every two seconds (a minute and more holding both
  instances) now takes one quiet moment. `footprint()` reports the instances dropped and not yet
  collected (`dropped`, `droppedBytes`). On the site's examples (Chrome 159, 5 s on each page, three
  runs each) the engines' memory peaks at 412 MiB on average, not 451, and a minute after the walk
  holds 75 MiB, not 95 (283 after a fast walk) (#555).
- WAT: a zero-length path (`*`, `?`) with a constant end matches that constant when the other end
  is a variable already bound to it (by `VALUES`, `BIND` or a join), in the graph or not, as on
  Rust; only with both ends variables must the match be a node of the graph. Maintained views of
  `sparql11/property-path#pp02` and `#pp28a` no longer lose the zero-length row (#619).
- Cost cases for the site's interactions, on every store (`test/cost-site.ts`): removing,
  moving, dragging, undoing and redoing a card, sorting a table, filtering and paging a data grid,
  arrow keys in a tree and a combobox, expanding a tree, a dialog, typeahead, a sheet's formulas,
  following links, and typing in a block editor, each the same after the app, its history and the
  collections around it grew. A card's move costs the board's size (#651) (#617).
- Constant cost is checked on every store: the cost harness (`test/cost-harness.ts`) runs the
  interaction cost test on WAT, Rust and Oxigraph, and counts the engines' batched reads
  (`matchBatch`) and prepared rule evaluation (`constructFor`) with `match`, `select` and
  `construct`, calls as well as rows (#617).
- Component shapes for the classes that had none: every series chart (one shared shape: a required `c:view` and its variables), the inputs and controls, overlays, feedback, actions, disclosure, navigation, data and layout components; `test/shape-coverage.test.ts` lists any component class left without one, unless allowed with a reason (#614).
- The framework's own words are `c:Phrase`s in English, Ukrainian, German and Arabic, read alike by each SPARQL rule and its function twin (`util.say`): about 110 names, buttons, placeholders and statuses that stayed English in every language. The framework shapes' `sh:message`s are translated too (their property shapes are named), and `test/phrases.test.ts` finds words a rule or twin writes as a literal (#612).
- The sheet is a WAI-ARIA grid (rows, column and row headers, `aria-rowindex`/`aria-colindex`, `aria-selected` on the selected range); toolbars take the arrow keys, Home and End with one tab stop for their buttons (`key:ToolbarNavigation`, used by `c:Toolbar`, `c:Taskbar`, the block editor's and the workbench's toolbars); a data grid column's separator says its maximum width (#613).
- Component styles mirror in a right-to-left page: the theme files' physical sides are logical properties, or carry `sty:physical` with the reason, and `test/rtl-sides.test.ts` checks it; a blockquote's bar, a flip control, a switch's thumb and a stepper's connector move to the other side in Arabic (#616).

## 0.1.0 (unreleased)

Engine ABI: 4.

The first release. Node 22.12 or later; Vite 8 for the browser and the plugin.

### Packages

- **`@semblance-dev/semblance`**, compiled JavaScript with its type declarations:
  - `.`: the runtime, independent of where it runs: `Runtime` and its projections, the incremental,
    stratified rule engine, the store interface (`GraphStore`), deltas, the namespaces, the HTML
    index and the HTML and text serializers, and the function-rule helpers (`labelOf`, `textOf`,
    `rdfList`, `namedList`).
  - `./web`: the browser. `mount` (a store with the ontologies and an app's graphs, loaded in slices
    that yield to the page; the theme compiled to a stylesheet, a projection patched into an element,
    its events routed to reactions; a server-rendered page taken over, or mounted in a shadow root
    with `isolate: 'shadow'`), the stores (`createStore`, `loadStore`, `loadStoreWithOntology`,
    `initWeb`), `addEngine` for the rust build, `DomRenderer`, and the hosts of connectors, snapping
    and lightboxes.
  - `./node`: the stores in Node (`loadStoreWithOntology` with the same signature as the web one;
    Oxigraph loaded only when an oxigraph or hybrid store is made), the Vite plugin (`semblance`), a
    site's static build, request handler and server (`buildSite`, `createHandler`, `listen`), the part
    of the ontology an app uses (`ontologySubset`), `SourceServer`, and all of `./server`.
  - `./server`: server-side rendering for any runtime, Cloudflare Workers included: `renderToString`,
    `renderToStream`, `renderDocument`, `defineSite`, a warm runtime per request (`warmRenderer`), a
    Content Security Policy with the hashes of the inline scripts and styles, and `engineStore`.
    Every runtime a render makes is disposed whatever throws; a page that did not render cleanly
    (`Rendered.errors`: ordering and attribute errors) is a 500 from the handler and fails a static
    build; a malformed address is a 400; neither sends a stack to the client (`onError` hears why);
    `renderToStream` reports to `onError` and cuts the stream on a failure after its head; a site's
    `csp` goes out as a header too. Server HTML keeps a leading newline in `pre`, `textarea` and
    `listing`.
  - `./views`: a store and SPARQL views kept current by deltas, without the ontology or the renderer
    (`openStore`, `openViews`, `createViews`, `followSource`, `httpTransport`); one entry for the
    browser and one for Node, each with its own types (`addEngine` is the browser's)
    ([docs/VIEWS.md](docs/VIEWS.md)).
  - `./migrate` (Node): moving a project's Turtle, and the SPARQL it holds, across component
    versions, forward and back (`migrate`, `verify`, `roundTrip`, `loadChanges`, the lock file).
  - `./virtual`: the type of the Vite plugin's `virtual:semblance/ontology`: the part of the ontology
    a site uses as a Jelly file of its own, fetched as the module is imported and read frame by frame
    (`JellyOntology`, for `mount`'s `ontology`).
  - `./ontology/*`: the ontologies, as Turtle.
  - The `semblance` command: `build` (a site's static, pre-rendered pages, a killed build worker
    failing the build; `--single` for one file, with the optional peer `vite-plugin-singlefile`),
    `serve` (rendered per request), `render` (one address), `subset` (the ontology a site uses),
    `migrate` (a project's Turtle across framework versions; `--check`, `--verify`, `--json`,
    `--from`, `--to`, `--accept-loss`, `--update`) and `changes` (what changed and why, for people
    and agents; `--json`, `--since`); each with `--help`.
- **`@semblance-dev/rdf-engine-wat`** (a dependency of the core, its default store) and
  **`@semblance-dev/rdf-engine-rust`** (an optional peer): Semblance's own SPARQL engine in two
  builds with the same results, each its WebAssembly (`./wasm`) and a module (`.`) naming its kind
  and ABI. A page adds the rust build with `addEngine`; Node uses it once it is installed. The core
  checks a build's ABI before it loads it.
- **`@semblance-dev/semblance-react`**: React as the component library under Semblance. `.` (hosted
  components drawn by React, with Semblance's events: `reactHosts`, `ReactHosts`), `./server`
  (the same, rendered on the server) and `./views` (`useRows`, `useView`: a maintained view's rows
  in React).

### The framework

- An interface is an RDF graph: components, layers, styles, behaviour, navigation, persistence and
  validation are ontologies, and an app is instances of their classes wired to its own vocabulary.
  Rules (SPARQL `CONSTRUCT`s, each with a function twin rendering the same HTML) project the graph
  into RDF/HTML, incrementally; a renderer patches it into the DOM, or serializes it as HTML or text.
- Siblings placed by order key (`sem:orderKey`) sort in one total order: a plain key is the tuple of
  its one component; numbers come before text, numbers by value, text by code point; keys equal so
  far are ordered by their text. The server and the client sort them alike, whatever order they
  came in (#603).
- A large parent (32 children or more) keeps its children placed by order key sorted as they come,
  go and change keys, and the DOM patcher places only the children that moved: one change under a
  list of 5,000 costs what it costs under 100 (#606).
- Host effects cost what a change added: snapping and lightboxes find their tracks and frames as
  they are added instead of searching the page after every change, and Tab in a modal dialog
  searches the dialog alone (#608).
- Each term is declared once, with one comment. A property shared by several components carries no
  narrow `rdfs:domain` (a reasoner no longer makes every bound control a `c:Segmented`):
  `ontology/domains.ttl`, generated by `npm run versions`, states `schema:domainIncludes` for each
  class whose shapes, rules or reactions use it, and the Reference lists the property under each
  (`change:shared-property-domains`, #611).
- A name means one thing. A chart point's derived share start and secondary axis are `c:shareStart`
  and `c:onSecondaryAxis` (`c:from`, `c:secondary` stay a connector's start and a split view's second
  pane), a source view's line number is `c:lineNumber` (`c:line` stays a connector's line style), a
  pagination button's page is `c:goesToPage`, a legend's series is a `c:LegendSeries` (`c:series` is
  the point's property; `semblance migrate` moves `a c:series`), and the block editor's reactions to
  Enter and to the selection are `c:SplitAtCaret` and `c:FollowSelection` (`change:overloaded-names-split`, #611).
- One idea, one name across components: the data items a Board, Calendar, Outline, RDF editor or
  List shows are `c:item`, the property holding an item's title or text is `c:labelProperty`, and the
  property ordering them is `c:orderProperty` (each component keeps its own tie-break). `semblance
  migrate` moves the earlier names both ways, by the class of the component that holds them
  (`change:items-named-item`, `change:label-property`, `change:order-property`, #611). It renames a
  predicate in a query where it is written, leaving the rest of the query as it was.
- The properties an app states or a shape constrains each say what they are (`rdfs:comment`, 115 added);
  `test/vocabulary.test.ts` lists the derived ones still without one, a list that only shrinks.
  `c:linkRank`, declared but never derived, is retired (`change:link-rank-retired`), and the
  workbench's "Renderings missing a SPARQL or function side" compares the two sides per modality,
  by each rule's `sem:modality` (#615).
- Components in groups (layout, navigation, inputs, forms, data, charts, overlays, windows, feedback,
  editors and more), with SHACL shapes, their WAI-ARIA patterns and keyboard navigation; ten
  themes, among them the structural Classic, Tracker, Doodle, Cupertino and Fluent, light and dark,
  at every width, and the chrome in English, Ukrainian, German and Arabic (right to left).
- `c:Button` and `c:Link` show a `c:logo` before their label. `c:AppBar` takes `c:endActions`, pinned
  to the bar's inline end; in an app bar a link among the actions is a control beside its buttons,
  and on a phone a link or button with a logo shows the logo alone, its label kept as its name. On a
  phone (`sty:CompactWidth`) cards, surfaces, specimens and dock panels take one step less inset, so
  what they hold fits at 320px.
- Interaction becomes RDF events; reactions turn each into one change, and every event is a member
  of a bounded LDES change log. An event's change and its change-log member are applied together or
  not at all: a reaction or a recording that throws leaves nothing behind. A `beh:Due` reaction that
  throws is reported (`SchedulerOptions.onError`, by default `console.error`) and its due time spent,
  the other due nodes still firing; two reactions to one event that set one single-valued property of
  one node are reported with a warning.
- Navigation: the address (path, query, fragment) is graph state, read and written by dimensions. A
  link (`c:to`) goes where its resource is shown, a value a dimension holds included (an instance of
  its property's `rdfs:range`): the page that shows it. A dimension without `nav:keyProperty` is
  spelled by `sem:slug`. Link destinations follow the viewer's language, even one changed in the
  same tick as the rules.
- Persistence (`per:Policy`): what to remember, where (this tab, this device, the browser's
  database) and whether it is on, as graph data ([PERSISTENCE.md](PERSISTENCE.md)).
- Retention: every stream's policies and horizon, offload to IndexedDB and recall, a memory budget
  and its pressure ([docs/RETENTION.md](docs/RETENTION.md)). LDES's `ldes:PointInTimePolicy` keeps
  what was appended from its `ldes:pointInTime` on; `ldes:LatestVersionSubset` keeps the
  `ldes:amount` newest versions of each entity (`ldes:versionOfPath`); `ret:pinned true` keeps a
  member whatever the policies say, and memory pressure does not take it, until it is unpinned. An
  offload's trim and a recall of the same chunk do not race.
- Maintained views (`iv:`): SPARQL views kept current by deltas, an interaction costing what it
  changes; templates (`iv:targets`, `iv:perReferrer`) may arrive at any time and hear of the
  referrers rules derive; a maintained rule whose view the one-time check rejects is evaluated
  without it ([docs/IVM.md](docs/IVM.md)). SUM and AVG of integers and decimals are exact (a
  scaled BigInt; AVG to 18 fraction digits, as evaluation does). A tick visits the views its change
  reaches: views are filed by what they read, a template's instances routed to the foci a change
  touches, and an instance that comes or goes is defined or dropped alone, so one change costs the
  same beside 10 formula views and beside 1,000 (`ViewTotals.steps`).
- The engine (ABI 4) answers several patterns in one call (`match_batch`; `Engine.matchBatch`, the
  stores' optional `matchBatch`): maintained views ask it for the partitions a change may start once
  per step.
- An error in one rule does not leave a tick half-applied: the engine evaluates the rest of the batch
  and the other rules, records what a pair holds whatever its commit throws, and throws the first
  error once the run is over; the runtime steps every projection and calls every input listener
  whatever one throws. `transaction()` takes in what its function changed before throwing, and
  throws the function's error.
- Constant factors: a member-wise SPARQL rule binds `$member` (`?member`) where the store has
  prepared queries, so a long list hands the engine one query text per focus; each rule's query
  declares only the prefixes it uses; a navigation re-runs only the link destinations that keep what
  changed (an index of `nav:keeps`); the Oxigraph store rebuilds itself in idle slices (`maintain`).
- A rule's state goes with its owner: when the last input type of an input-only rule's owner leaves,
  its output, reads, followed queries, member registrations and pending work go too, without
  evaluating the owner.
- Server-side rendering and taking over the rendered page ([docs/SSR.md](docs/SSR.md)); the head's
  sticky-top script stops at takeover. Startup is recorded step by step in
  [docs/SUBSET.md](docs/SUBSET.md) (`mount`'s `sem:mount:*` marks): authored content parses the
  ontology once, its store a copy of the trusted one. A static
  build writes `semblance-graphs.json` beside its pages (the graphs each page names): a click while
  the rest of the graphs arrive takes in what the page reached names first, and the rest in slices.
- Safe authoring: what an authored graph may render ([docs/SAFETY.md](docs/SAFETY.md)).
- RDF Jelly, binary and streaming ([docs/JELLY.md](docs/JELLY.md)).
- Versions and changes: each component has a version and a hash of what the ontology says about it;
  every change states why and what, with migrations forward and back
  ([docs/MIGRATIONS.md](docs/MIGRATIONS.md)). A retired term is reported at run time, and moved on
  the way in where it was renamed. `c:ChangeLog` shows a change log (`chg:Log`) release by release,
  `c:ChangeEntry` one change with its migrations (`c:MigrationView`: renames, examples as a diff, the
  SPARQL Updates, what going back loses), `c:ComponentHistory` a component's versions; the
  framework's own log is made from the change files, the release tags and the history of
  `ontology/versions.ttl`, and semblance.dev publishes it at /changes/, as Markdown under
  /llms/changes and as an Atom feed.

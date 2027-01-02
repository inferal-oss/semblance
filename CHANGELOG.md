# Changelog

`@semblance-dev/semblance`, `@semblance-dev/semblance-react`, `@semblance-dev/rdf-engine-wat` and
`@semblance-dev/rdf-engine-rust`, released together with one version.
Versions are 0.x: a minor release may break, a patch does not ([docs/RELEASING.md](docs/RELEASING.md)).
Each entry states the engines' ABI version (`rdf-engine/ABI.md`). What changed in each component,
with the migrations to move a project's Turtle across it, is at <https://semblance.dev/changes/>
and from `semblance changes`.

## Unreleased

- **Breaking: a build fails on HTML of the app's own** outside an island (`semblance build`, and `vite build`
  with the plugin; its `check: false` leaves it off): in host code (`innerHTML`, `createElement`, JSX, …), in
  the page's file, in a rule or a function that renders, and as elements in the data. `semblance check`
  reports it as an error, the dev server says it in its terminal, and in a development build the page shows a
  banner (`mount`'s `check: false` leaves that off). Make it of components; what exists already (an editor, a
  map) goes in an `ext:Island`. A component class of your own that renders HTML says why:
  `[] a um:Exception ; um:component ex:SeatMap ; um:because "…"`, which each report lists (#731).
- **Breaking: a build fails on styles over the components** too, in the same places (#732): a stylesheet's rules
  for more than `html`, `body` and the mount element, or that set a `--sem-*` token; a `sty:StyleRule` on a
  component, a subclass of one or the inside of one; a `sty:Theme` that says more than tokens, colors and fonts;
  styles set in host code. Say it with the components' properties, or in a theme that gives the tokens values.
  Rules under a theme of your own, for what you render yourself, and for an island stay. A look that is part of
  a class of your own says why: `um:component` and `um:because`, as above.
- **Apps can be inspected by Semblance DevTools** (`packages/devtools`, a Chrome extension in development):
  `mount` puts an app in a registry on the page in every build but a production one; `devtools: true` or
  `false` says so either way. [docs/DEVTOOLS.md](docs/DEVTOOLS.md) has how to install it.
- **A guide in the package** (`guide/`): every component by what it is for, its properties and an example
  that loads, how components are wired to data, and what to say instead of CSS. Its first page is
  [docs/USING.md](docs/USING.md). The site has the same for the latest version, first in
  <https://semblance.dev/llms.txt>.
- **`semblance check`**: terms that do not exist or no longer do, shapes not met by any component (also those
  not on the first screen), a data grid none of whose members can
  be a row, a chart whose view is not maintained, components restyled or built by hand, a page inside an
  island. `semblance build` says the same, shorter, when it is done.
- **Boxes include their padding in every page** (`box-sizing: border-box` is in the framework's styles),
  a `c:Stack` that says no arrangement is a column whose gap holds, a search field or a key figure in a
  column keeps its own height, and names and values stay readable in a narrow one.
- **Semblance's engines keep empty named graphs**: `CREATE`, `CLEAR` and the target of `COPY`, `MOVE` and
  `ADD` leave a graph that `GRAPH ?g` finds while it is empty; `DROP` ends it. The Rust engine now refuses,
  as the WASM one did, to `CLEAR`, `DROP`, `COPY`, `MOVE` or `ADD` a graph that does not exist without
  `SILENT`. The WASM engine keeps an absolute IRI as written (`<http://a/b/../c>`), as the Rust one did.
- **`LOAD` reads RDF/XML** (`application/rdf+xml`).
- **A `c:Progress` is shown unless `c:active` is false.** One to be hidden until something starts says so.
- **Graphs can come in ahead of need**: `ret:loadAhead` on the app's `ret:MemoryBudget` (`ret:Near`, `ret:Eager`),
  with a host that passes `bring` to `anticipate`. Not given, graphs load when needed, as before (#712).
- **A part below what a change shows can come after the page has painted**: `sem:afterPaint true` on it, with a
  host that sets `Runtime.paintFirst` and calls `painted()` and `afterPaint()` (#716).
- **`semblance migrate` reports a retired term whose name holds a `-` or a `.`** where code builds it
  (`NS.c + 'a-b'`); it missed them (#659).

## 0.1.0 (2026-12-11)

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
  A collection marked `ret:Fragmented` keeps its owned data out of memory a fragment at a time, written
  to IndexedDB before it leaves and read back when a rule, a view or the page needs it; what cannot be
  stored stays and is announced (RETENTION.md §9). Engine stores compact in idle time once the store has
  been quiet (`compaction.quiet`), at under 0.7 of their memory, and `footprint()` reports the instances
  dropped and not yet collected (`dropped`, `droppedBytes`) (#555, #668). Pages load the graphs they
  name as they need them (#553).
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
- Constant cost is checked on every store (WAT, Rust, Oxigraph): the cost harness
  (`test/cost-harness.ts`) counts batched reads and prepared rule evaluation as well as matches, and
  the site's interactions (a card moved or undone, a table sorted, a grid filtered and paged, a tree
  and a combobox by keyboard, a sheet's formulas, a block editor typed in) cost the same however the
  app, its history and its collections grew (`test/cost-site.ts`) (#617, #651).
- Every component class has a SHACL shape, and `test/shape-coverage.test.ts` names any left without
  one (#614).
- The framework's own words are `c:Phrase`s in English, Ukrainian, German and Arabic, read alike by
  each SPARQL rule and its function twin, and the framework shapes' messages are translated (#612).
- The sheet is a WAI-ARIA grid; toolbars take the arrow keys, Home and End with one tab stop
  (`key:ToolbarNavigation`); a data grid column's separator says its maximum width (#613).
- Component styles mirror in a right-to-left page: the themes use logical sides, or say why a side is
  physical (`sty:physical`) (#616).
- WAT and Rust agree on zero-length paths (`*`, `?`) whose other end is already bound (#619).
- Versions and changes: each component has a version and a hash of what the ontology says about it;
  every change states why and what, with migrations forward and back
  ([docs/MIGRATIONS.md](docs/MIGRATIONS.md)). A retired term is reported at run time, and moved on
  the way in where it was renamed. `c:ChangeLog` shows a change log (`chg:Log`) release by release,
  `c:ChangeEntry` one change with its migrations (`c:MigrationView`: renames, examples as a diff, the
  SPARQL Updates, what going back loses), `c:ComponentHistory` a component's versions; the
  framework's own log is made from the change files, the release tags and the history of
  `ontology/versions.ttl`, and semblance.dev publishes it at /changes/, as Markdown under
  /llms/changes and as an Atom feed.

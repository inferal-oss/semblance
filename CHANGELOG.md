# Changelog

`@semblance-dev/semblance`, `@semblance-dev/semblance-react`, `@semblance-dev/rdf-engine-wat` and
`@semblance-dev/rdf-engine-rust`, released together with one version.
Versions are 0.x: a minor release may break, a patch does not ([docs/RELEASING.md](docs/RELEASING.md)).
Each entry states the engines' ABI version (`rdf-engine/ABI.md`).

## Unreleased

- Hosting: the request handler answers a malformed address 400 and a failed render 500 with no
  stack (`listen` too; `onError` hears why), a page that did not render cleanly (`Rendered.errors`,
  new: ordering and attribute errors, once only on the console) is a 500 and fails a static build,
  and a site's `csp` goes out as a header too. A build worker killed before it reports fails the
  build, naming the signal, instead of hanging it. Every runtime a server render makes is disposed
  whatever throws, the handler's stylesheet is rendered once, `renderToStream` reports to `onError`
  and cuts the stream on a failure after its head, and a route segment `.` or `..` is refused (#602).
- A server-rendered page mounted with `isolate: 'shadow'` answers clicks, submits and typing: the
  mount lets the server's copy go and stops the capture script, which had kept every event in the
  shadow root for a takeover that never came (#601).
- Server HTML keeps a leading newline in `pre`, `textarea` and `listing` (the HTML parser drops
  the first one), and the head's sticky-top script stops observing once the client takes over (#604).
- Startup (#609). The Vite plugin's `virtual:semblance/ontology` is a Jelly file of its own, fetched
  as the module is imported and read frame by frame; `mount` loads its store in slices, yielding to
  the page, whichever ontology it is given (`ontology` takes the plugin's `JellyOntology`, or
  Turtle). Authored content parses the ontology once: the author's store is a copy of the trusted
  one. `./node` loads Oxigraph only when an oxigraph or hybrid store is made. GETTING-STARTED sets
  up the plugin and `subset: true` from the start, and docs/SUBSET.md records the startup, step by
  step (`mount`'s `sem:mount:*` marks, `scripts/ssr-load-profile.mjs`).
- The public API settled before 0.1.0 (#605). `loadStoreWithOntology(kind, ontology, ...graphs)`
  has one signature in `./web` and `./node` (the web one took store options second). `./views`
  has an entry and types per platform: Node's has no `addEngine`. `./migrate` is Node's alone (a
  `node` condition). `.` no longer exports `SWEEP_GRACE_MS`; the function-rule helpers are
  `labelOf`, `textOf` (was `text`), `rdfList` and `namedList` (was `nodes`). `./node` re-exports
  all of `./server`. `semblance build --single` needs `vite-plugin-singlefile`, now an optional peer,
  and says so; `vite` is a peer at `^8`; `engines` asks Node 22.12 or later, and the Package
  workflow checks Node 22 and 26. `semblance migrate --help` and `semblance changes --help`.
- An error in one rule no longer leaves a tick half-applied (#597): the engine evaluates the rest of
  the batch and the other rules, records what a pair holds whatever its commit throws, and throws the
  first error once the run is over; the runtime steps every projection and calls every input
  listener (storage, the address, the scheduler) whatever one throws, and derives again a projection
  whose error the engine did not contain. `transaction()` takes in what its function changed before
  throwing, and throws the function's error.
- A maintained rule whose view the one-time check rejected stays evaluated: the fallback no longer
  hosts the same view again (#599). A change that defines rules still re-runs what reads where we
  are, so link destinations follow a language changed in the same tick (#604).
- Constant factors (#610): a member-wise SPARQL rule binds `$member` (`?member`) where the store has
  prepared queries, so a list of thousands hands WAT's prepared-query cache one text per focus, not
  one per member; each rule's query declares only the prefixes it uses (a few lines, not sixty);
  a navigation re-runs the link destinations that keep what changed from an index of `nav:keeps`,
  without looking through every link's output; the Oxigraph store rebuilds itself in idle slices
  (`maintain`) instead of in the delete that crosses its threshold (seconds with the site loaded).
- Maintained views: SUM and AVG of integers and decimals are exact (#600). They added in a double, so
  0.1 + 0.2 was `0.30000000000000004` and 10^16 + 1 − 10^16 was 0; integers and decimals now add as
  a scaled BigInt, AVG divides to 18 fraction digits as evaluation does, and the strict comparison
  with a from-scratch run reads them exactly (floats and doubles still to 12 digits).
- A reaction that throws no longer leaves its event's triples in the events graph, and an event's
  change and its change-log member are applied together or not at all: a recording that throws
  takes back the change. A `beh:Due` reaction that throws is reported (`SchedulerOptions.onError`,
  by default `console.error`) and its due time spent; the other due nodes still fire and the timer
  is armed again. Two reactions to one event that set one single-valued property of one node
  (`owl:FunctionalProperty`, or both replacing its value) are reported with a warning (#598).
- An offload's trim no longer races a recall: a chunk trimmed while it was being read is left to the
  trim, instead of the newest chunk falling out of the index (#604).
- Engine ABI 4: `match_batch` asks the engine several patterns in one call (`Engine.matchBatch`,
  the stores' optional `matchBatch`). Maintained views ask it for the partitions a change may
  start, once per step: the sales dashboard's batch of orders crosses into the engine 2,616
  times instead of 11,222 (#248). Serve this release's own engine builds with it.
- `semblance migrate` moves a project's Turtle across framework versions, forward and back, including the SPARQL it holds, and reports what it cannot reach; `semblance changes` says what changed and why, for people and agents ([docs/MIGRATIONS.md](docs/MIGRATIONS.md), `@semblance-dev/semblance/migrate`, #473).
- Each component has a version, and a retired term is reported at run time, moved on the way in where it was renamed.
- Retention: `ret:pinned true` on a stream's member keeps it whatever its policies say, and memory
  pressure does not take it, until it is unpinned. LDES's `ldes:PointInTimePolicy` keeps what was
  appended from its `ldes:pointInTime` on, and `ldes:LatestVersionSubset` keeps the `ldes:amount`
  newest versions of each entity (`ldes:versionOfPath`); its amount was read before as the stream's
  newest members, which let go of versions LDES keeps (#530, [docs/RETENTION.md](docs/RETENTION.md) §8.1).
- Changes as a page: `c:ChangeLog` shows a change log (`chg:Log`) release by release, the unreleased first; `c:ChangeEntry` one change with its migrations (`c:MigrationView`: renames, examples as a diff, the SPARQL Updates, what going back loses); `c:ComponentHistory` a component's versions. `src/changes/records.ts` makes the framework's log from the change files, the release tags and the history of `ontology/versions.ttl` (`chg:Release`, `chg:Step`, `chg:releasedIn`, `chg:recorded`, `chg:commit`). semblance.dev publishes it at /changes/, as Markdown under /llms/changes and as an Atom feed (#564).
- A link (`c:to`) to a value a dimension holds that no component shows (an instance of its property's `rdfs:range`) goes where that value is shown; a dimension without `nav:keyProperty` is spelled by `sem:slug` in the SPARQL rules too (`change:links-to-dimension-values`, #564).

- A static build writes `semblance-graphs.json` beside its pages (the graphs each page names). A
  click while the rest of the graphs arrive takes in what the page reached names first, and the
  rest in slices, instead of everything in one long task (`arrive`, `src/slices.ts`).
- An input-only rule's state goes with its owner's last input type: its output, reads, followed
  queries, member registrations and pending work, without evaluating the owner, at the cost of that
  owner's pairs. A rule that leaves drops its own pairs, held and parked work and order (#242).
- Maintained views: a template (`iv:targets`, `iv:perReferrer`) that arrives after start, before
  its referrers, now hears of the referrers rules derive.
- On a phone (`sty:CompactWidth`) a card's body, a surface's own inset, a specimen and its stage
  take one step less inset, and a dock panel's header wraps its actions below its title, so what
  they hold fits at 320px (#246).
- `c:Button` shows its `c:logo` (a component, e.g. a `c:Emblem`) before its label, as `c:Link` does.
  In an app bar a `c:Link` among the actions is a control beside its buttons (a control's height, the
  bar's text colour; an emblem alone is a square control), and on a phone a link or button with a
  logo shows the logo alone, its label kept as its name (#550). The site's bar links to its source.
- `c:AppBar` takes `c:endActions`: actions pinned to the bar's inline end, after the More button on a
  phone, at the end of the actions' row on a wider screen (follow-up to #550). The site's link to its
  source is there.

## 0.1.0 (not yet published)

Engine ABI: 3.

The first release.

- `@semblance-dev/semblance`: compiled JavaScript with declarations for `.`, `./web`, `./node`,
  `./server` and `./virtual`; the ontologies (`./ontology/*`), the Vite plugin (`semblance` from
  `./node`) and the `semblance` command.
- `@semblance-dev/rdf-engine-wat` (a dependency of the core) and `@semblance-dev/rdf-engine-rust` (an
  optional peer): the engine's two builds, each its WebAssembly (`./wasm`) and a module naming its
  kind and ABI; a page adds the rust build with `addEngine`.
- `@semblance-dev/semblance-react`: React as the library under Semblance, `.` and `./server`.

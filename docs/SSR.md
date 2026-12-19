# Server-side rendering

A Semblance page can arrive already rendered: as files a static host serves (built
beforehand, one per address) or rendered per request by a server. The browser paints it before
any script runs. The client then loads the engine and the graph, projects the same graph at the
same address, and **takes the page over**: it pairs the nodes of its projection with the DOM the
HTML parser made, in document order, without creating any. Clicks and typing that happened in
between are kept and replayed. The design and the measurements behind it are in
[#201](https://github.com/inferal-oss/semblance/issues/201).

On semblance.dev, a cold load's first paint went from 908 ms to about 300 ms on a desktop and
from 9.8 s to under 1 s on a throttled phone (Slow 4G, CPU slowed 4×). The page becomes
interactive when its client has loaded and taken it over. Until then, links work: they are
real links to pages of their own.

## The pieces

| what | where |
|---|---|
| A site description: root, graphs, what the host writes before projecting | `defineSite` (`src/server/site.ts`) |
| One address rendered: the root's HTML, the stylesheet, `lang`/`dir`, the status | `renderToString` (`src/server/render.ts`) |
| The same as a stream: the head goes out first, the root once the rules are done | `renderToStream` (`src/server/stream.ts`) |
| A whole document from the client build's `index.html` | `renderDocument` (`src/server/document.ts`) |
| Every address of a site, beforehand | `buildSite`, the Vite plugin `semblance()`, `semblance build` |
| Per request, in Node (or anything with the Fetch API's `Request`/`Response`) | `createHandler`, `listen`, `semblance serve` |
| The client's side: adopt, skip the stylesheet, replay | `mount()` (automatic), `takeOver` (`src/web/takeover.ts`) |

`@semblance-dev/semblance/server` is platform-neutral: it renders a store that you load (Deno and
workers pass the engine's WebAssembly module themselves). `@semblance-dev/semblance/node` adds
loading, the static build, the request handler and the Vite plugin.

## A site

```ts
// semblance.config.ts
import { readFileSync } from 'node:fs'
import { defineSite } from '@semblance-dev/semblance/node'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

export default defineSite({
  root: 'https://example.org/hello#page', // what the client mounts
  graphs: () => [read('tally.ttl'), read('app.ttl')], // the app's Turtle
  // setup(store, { single })  after loading, before the address is read
  // prepare(store)            after the address is read, before projecting
  // layers(store), prefer, functions, documentAttributes(store), routes(found)
})
```

The rule is that the server and the client must do the same things to the graph, in the same
order, before their first projection. `mount()` reads the address, runs `prepare` and projects in
the graph's language. A host with its own start sequence (the site's `demo/main.ts`) shares those
writes with its site description (`demo/site.ts`). That is what makes the page the client renders
first the same as the page it received, node for node. A test checks it
(`test/ssr.test.ts`).

## Building a static site

```bash
npx semblance build            # dist/: the client, and one rendered page per address
npx semblance build --single   # one self-contained file, rendered too
```

`--single` inlines everything with `vite-plugin-singlefile`, an optional peer:
`npm install --save-dev vite-plugin-singlefile` first (the command says so when it is missing).

Or add the plugin to your Vite config:

```ts
import { semblance } from '@semblance-dev/semblance/node'
export default defineConfig({ plugins: [semblance({ config: 'semblance.config.ts' })] })
```

After the client is built, the plugin:
- renders each address the site's location names (`routesOf`): every combination of its path
  dimensions' values (`nav:Path`), in every language it carries, including a section's parent on
  its own (`/docs/` as well as `/docs/rules/`);
- writes each to `<path>/index.html`, from a fresh store, on worker processes;
- writes the stylesheet once (`semblance.css`, which the client does not compile again);
- writes `404.html`, the client alone, for any other address;
- with `preload: true`, puts in each page's head a `modulepreload` for the modules the first
  moments need and a `preload` for the engine's WASM. This is off by default: the preloads share
  the network with the stylesheet that the first paint waits for. semblance.dev on a throttled
  phone painted at 1.9 s with them and at 0.9 s without; it was interactive 0.6 s sooner with
  them.

semblance.dev has 216 pages: 54 places in 4 languages. They render in about 16 s on 4 workers.

With `--single` (or Vite's mode `single` and vite-plugin-singlefile), the one file is rendered
with everything inline: the scripts, the stylesheet, and the WASM of the engine and the layout
solver. A file has no paths, so the site description's `setup` moves where we are into the
fragment (`carryInFragment` in `demo/site.ts`).

## Paths

A page of its own needs an address a server sees, so a location's dimensions are carried by the
path (`nav:Path`, `ontology/layers/navigation.ttl`): `/docs/rules/`, `/uk/components/inputs/`.
The path starts at the location's `nav:base` (`setBase`; Vite's `base`). A value marked
`nav:implicit` is left out (English: `/docs/`, not `/en/docs/`; the home page: `/`). A link spells
what shows its resource, and keeps where we are for the rest: the language, and the page for what
is on every page. The navigation effect takes over clicks on links to the location's own paths
(a step in the history, not a page load). A fragment that spells path dimensions, as links did
before paths, is still read, and the address is rewritten as a path. The
target stays in the fragment: `/components/inputs/#inp-codes-spec`. The Reference's term is a
path too (`/reference/c:Window/`); it is shown in place (`nav:rendersInPlace`), so the build
renders a language's terms one after another in one runtime rather than each from a fresh store.

Relative URLs in the data resolve against `nav:base` too, not against the page's own path: an
image's `c:image "photos/harbour.jpg"` is `/photos/harbour.jpg` on `/examples/photos/` and every
other page, `/docs/app/photos/harbour.jpg` under a base path. The HTML index writes every relative
`href`, `src`, `poster`, `action`, `formaction` and `cite` after the base (`resolveUrl`,
`src/render/html-index.ts`), so the server's HTML, the client's DOM and the live examples'
sandboxes (which take their site's base) agree, and a rule and its function twin still render the
URL as the data has it. URLs with a scheme, from the root, or within the document (`#…`, `?…`) are
left as written. A one-file build has no base (`nav:base` is absent): its URLs resolve against the
file itself. A `<base href>` in the document was the alternative; it would send in-page links
(`#main`) and the navigation effect's relative addresses to the base's page instead.

A link that keeps where we are reads a value its focus cannot reach (the language is a property of
the app, not of the link). Its rendering says so with `sem:readsLocation`. Each link's
destination also states which dimensions it kept (`nav:keeps`), and the engine re-runs it only
when one of those changes. A language switch re-runs every link. A page switch re-runs only the
links to what is on every page.

## Serving per request

```bash
npx semblance serve --assets dist --port 3000
```

```ts
import { createHandler, listen, loadSite } from '@semblance-dev/semblance/node'
const site = await loadSite('semblance.config.ts')
await listen(createHandler({ site, assets: 'dist' }), 3000)
```

The handler serves the built client's files as they are, and renders every other address for
the request from a fresh store. The status is 404 when no location names the address.
`embed: true` inlines the stylesheet: with a single-file client build as the template, a response
is one self-contained document. `createHandler` returns `(Request) => Promise<Response>`, so it
also serves from Deno, Bun or a worker.

Rendering per request from a fresh store costs one load of the graph and one first projection:
about 0.3 to 0.5 s for semblance.dev's whole graph, and 0.1 s for examples/hello. With `warm: true`
the handler renders from runtimes loaded once, one per language, and moves one to each request's
address instead (`siteRenderer`, `warmRenderer` in `src/server/warm.ts`; #383):

```ts
await listen(createHandler({ site, assets: 'dist', warm: true }), 3000)
```

A move is one change: back from what the last address read into the graph, then what this one
reads, as the client reads its URL before its first projection (`addressDelta`, which
`Navigation.restore` uses too). The page is serialized without the components placed under a
hidden element (`shownOnly`): a section an earlier request showed is not on a page a fresh store
renders. A live example's rendering is kept by its sources and languages, since they do not change
on a server. Requests are rendered one at a time; a render that fails drops the runtimes. A test
renders the site's addresses in an order that crosses pages, sections, languages, a Reference term
and a 404, warm and from a fresh store, and finds them the same (`test/warm.test.ts`).

On semblance.dev, the first request in a language costs what a fresh store costs; after that, an
address costs what it changes: 50 to 300 ms the first time a page is shown (its rules run), 7 to
10 ms when it is shown again, where a fresh store took 300 to 500 ms each time. The handler does not
call `prepare` per request, so a site's `prepare` must not depend on the address.

### When a render goes wrong

A render can throw (a rule that fails, a host library), or finish with errors of the rendering:
siblings no order places, an attribute given two values. Those are rendered as far as they could be
and listed in `Rendered.errors` (a stream's `onError` hears them), never only on the console.

- **The request handler** answers `500 Internal Server Error`, with nothing more in the body, for
  either; `onError` (by default `console.error`) hears why on the server. An address that does not
  decode (`/%ff`) is `400 Bad Request`. `listen` answers 500 the same way when a handler throws.
- **The static build** fails, naming the page and its errors: a page is not written as if it worked.
  A route with a segment `.` or `..` (a slug from data, a `Site.routes` result) is refused, and no
  page is written outside the output directory. A render worker that exits or is killed (an
  out-of-memory kill) before it reports its pages fails the build, naming the signal.
- **A stream** has sent its status and head before the rules run. A failure before the head errors
  the stream before its first chunk, so a server can still answer 500. A failure after it cuts the
  stream: the response ends without the rest of the document, so the browser and any cache see an
  incomplete response rather than a page that worked, and `onError` hears why. Errors of the
  rendering are reported to `onError` and the rest of the page is sent. A caller that must answer
  with an error status renders with `renderToString` instead.

Every runtime a render makes is disposed on every path, its store with it: `project`,
`renderSite`, the handler, `renderToStream` and the stylesheet the handler serves (rendered once,
however many requests ask for it first).

## Authored content and a Content Security Policy

A graph you do not trust renders on the server under the same policy as in the browser: pass
`policy: authoredPolicy(trustedStore)` to `renderToString` or `renderToStream`, read from a store
without the author's graph. The HTML is the browser's, refused nodes included, so the take-over
matches. A site's own graphs are trusted; its live examples are rendered authored (below).

Its rules are bounded as in the browser: a projection over the policy's work budgets (time, rule
evaluations, output) is stopped and rendered as far as it got, reported through `onRefused`, and
`Rendered.exceeded` says why ([SAFETY.md](SAFETY.md#work-budgets)).

A rendered document carries inline scripts (the platform mark, the event capture, and the
first-paint script of what the visitor chose) and, by default, an inline stylesheet.
`renderDocument(template, rendered, { csp: true })`, or a site's `csp` (which the static build and
`semblance serve` pass on), puts the recommended Content Security Policy first in its `<head>`, with
the hashes of exactly those scripts and styles, and Trusted Types required:
[SAFETY.md](SAFETY.md#content-security-policy). `contentSecurityPolicy(opts)` gives it as a header;
the request handler sends that header too, with the same hashes and what a `<meta>` cannot carry
(`frame-ancestors`, `report-uri`).

## Supported combinations

What `mount()` supports, with and without HTML a server rendered into its element. Each row is a
test (`test/combinations.test.ts` reads this table): the page renders, answers a click, and nothing
of the server's copy or its event capture is left behind. A combination claimed here without its
row fails that test; a row it does not know how to build fails it too.

| content | isolate | server-rendered |
|---|---|---|
| trusted (`graphs`) | none | no |
| trusted (`graphs`) | none | yes |
| trusted (`graphs`) | shadow | no |
| trusted (`graphs`) | shadow | yes |
| authored (`authored`) | none | no |
| authored (`authored`) | none | yes |
| authored (`authored`) | shadow | no |
| authored (`authored`) | shadow | yes |

Server-rendered with `isolate: 'shadow'` is rendered anew in the shadow root, not taken over
([SAFETY.md](SAFETY.md#in-a-shadow-root)); without it the server's HTML is taken over in place.

## What the visitor's settings do before scripts run

- **Colour scheme and reduced motion** follow the system in CSS (`light-dark()`,
  `sty:underMedia "(prefers-reduced-motion: reduce)"`), so the HTML is right without a script.
- **The language** is part of the path, so each language's page is rendered as it is.
- **Remembered choices** (a theme picked on this device, the inspector open in this tab) are restored by the
  client. What differs from the page as rendered is patched at takeover, like any change.

## Taking over

`DomRenderer.adopt()` walks the index and the DOM together:
- it splits text nodes the parser joined, and creates empty ones;
- it skips comments;
- it compares tag names case-blind, because a parser may lower SVG names;
- on a mismatch (another tag, other attributes) it patches that node as a flush would, and counts it.

Host-owned slots keep their content: islands' custom elements, live examples.

## Live examples

A live example (`c:LiveExample`) runs in a sandbox of its own: a store, a runtime and projections
of its own (`src/sandbox.ts`). With `sandboxes` in the render options (`renderSite` and the
build pass them: a store of the site's kind), the server builds the sandbox of every example the
page shows, as the browser builds it: the same sources, the same languages, the same turn limit
(1.5 s). It serializes the rendering, the text (`c:textPreview`) and the data's RDF editor
(`c:dataPreview`) into the example's slots, then lets the sandbox go: one sandbox per example
shown, built and disposed while the page renders (`prerenderSandboxes`). The page shows the
example before any script runs. Its frame says `data-sem-state="pending"` until the client's
sandbox runs.

An example's sources are authored content ([SAFETY.md](SAFETY.md)): its projections and its
styles are rendered under the `safe:Authored` policy, read from the site's store, and what the
policy refuses is listed among its warnings, on the server as in the browser.

A build that fails writes its problem to the page's graph, as the browser's host does. The frame
then shows it (`broken`), and the panes stay empty. A styled example (one that declares its own
`sty:` rules) carries its scoped styles in a `<style>` beside its rendering.

The client still builds a sandbox when its slot comes near the view (`Sandboxes`' `defer`), not
during the first moments, once the whole ontology's text has arrived (the site's own graph need not
have taken in the rest yet), and mounts it in a task of its own (`pace`). The home page's todo is
live 0.3 s after the page is interactive on a laptop, 0.9 s with the CPU slowed 4× (it was 5 to 6 s,
and 8 s, while it waited for the site to take in every graph, its clicks held all that time and then
replayed together: two clicks on a checkbox undid each other). The first sandbox of a slot the server rendered takes its elements
over (`DomRenderer.adopt`, `Sandboxes.adopted`) rather than replacing them: its first projection
is the server's, so no node is created, and nothing flashes or moves. Its own stylesheet replaces
the server's `<style>`. The frame then reads `live`. A source edit remembered from earlier in the
session differs from what the server rendered, so it is patched, like any change. The server marks
each example's rendering `data-sem-ssr`, a region of its own to take over: what is done there before
its sandbox runs (a todo ticked, one typed and added) is kept and happens once the sandbox has
taken the region over, never on a control that changes while the graph does not.

`PLATFORM_SCRIPT` (`src/web/platform.ts`) sits in the head, ahead of the stylesheet: it marks
`<html data-sem-platform="apple">` on macOS, iOS and iPadOS before the first paint, so the key
hints show `⌘K` rather than `Ctrl+K` from the start. A page the client renders itself is marked
when it mounts (`markPlatform`), alike. Either way a hint's box holds both spellings and is as wide
as the wider one, so nothing moves when the platform is marked, late or never.

`STICKY_TOP_SCRIPT` (`src/web/sticky-top.ts`) sits in the head too: it finds the app bar as the
parser adds it and follows its size, setting `--sem-sticky-top` (the bar's height and 12px when it
sticks), so a side column that sticks to the top (`pos:StickToTop`) is laid out below the bar in
the first paint, not at the stylesheet's fallback for a bar of two rows and then moved. A ResizeObserver
reports before the frame is painted. Once the document is parsed the client follows the bar
(`attachStickyTop`, which `mount` attaches), as it does on a page it renders itself.

The script `rememberedScript` makes (`src/web/remembered.ts`) sits ahead of the template's first
stylesheet, and puts back what the visitor chose before the first paint: colours are `light-dark()`
pairs and themes are attributes over one stylesheet, so nothing needs rendering twice, only the
switches have to be right. What it reads comes from the graph (`src/server/remembered.ts`): every
`per:Policy` with a `per:subject`, in a scope with a `per:webStorage`, over a hooked property
(`sty:hookAttribute`) of the document (`documentAttributes` carries its hook) or of the mounted root.
It sets the document's switch and the `<meta name="color-scheme">` the empty page is coloured by at
once, then the root's and those of the controls bound to the properties
(`data-sem-remembered`, `per:RememberedChooser`) as the parser reaches them, in a mutation observer's
callback, which runs before the browser can paint what was added. It reads the store the policy's scope names
(`per:webStorage`), the same one the client restores from: the site keeps how it looks in
`localStorage` (`per:Device`), so a new tab, a reload and a deep link are painted in it as well. The client's first projection is
then what is on the page: `adopt` finds no mismatch and nothing is rewritten. A policy in IndexedDB
(`per:Database`), a `per:construct` policy or one over another node's hook is restored by the client,
as before.

`CAPTURE_SCRIPT` sits right before the mount element, so it runs before any of the HTML it keeps
events for has arrived. It keeps clicks (on anything but a link) and submits, holding them back,
and it keeps `input` and `change` while letting them happen (what was typed stays in the field); no
listener sees a kept event. After takeover, `replay()` dispatches
each kept event again on its element, except those in a region still marked `data-sem-ssr` (a live
example): they stay kept until that region's own takeover (`replayKept(region)`). The script stops
keeping once no region is left.

## Making the first moments cheap

The client's first projection is no longer on the first-paint path, but it is still the time to
interactive. Two things make it cheaper:
- **Provenance on demand** (`provenance: 'onDemand'`). PROV-O is recorded from the end of the
  run in which a rendering that reads it first runs: one whose SPARQL names what the engine
  writes, or one marked `sem:readsProvenance true` (the inspector, a card's back). It is then
  recorded for everything derived so far too. The site's landing page no longer pays for it, which
  was about 40% of its first rule run.
- **Deferred sandboxes:** a live example's store is built when its slot comes near the view.

## Without scripts

The pages work without scripts:
- **Links** are real links to pages of their own.
- **Choosers of a place:** a segmented control or a nav list over a dimension the path carries
  (the app bar's pages, the docs' sections) renders as a GET form of submit buttons. Each option
  has the address it sets as its `formaction` (`c:SegmentedDestination`), keeping where we are for
  the rest: the language, and the section the page remembers. With scripts, the navigation effect
  cancels the submit and the option's reaction sets the value, as for any click.
- **The Reference's terms** are pages too (`/reference/c:Window/`). They are rendered beforehand
  in English (about 1,600 pages; all four languages would be 650 MB). A term page in another
  language is rendered by the client, from `404.html`, like any address the build did not render.

What still needs the client: a choice made in a picker (the phone's compact form of those
choosers, a `<select>`), every control that changes the graph rather than the address, and
announcements.

## Bytes

A page needs part of the site's graphs to render, and a client that waits for all of them is
interactive late: the ontology and every example's graph are most of a phone's wait, since the page
itself paints from the HTML. So each page names the graphs its client needs first, and the client
loads those, takes the page over, and loads the rest in idle time (`Site.pageGraphs`,
`src/server/page-graphs.ts`).

- **The build finds them.** After rendering a page, it renders it again with function rules,
  whose reads are traced: a graph is needed when it states a triple the page read (a subject and
  predicate some rule read for something it renders), describes a rule with output, a node with
  output or a class of one. Reads made for the viewer (every term's label in its languages, kept
  whether or not a page shows it) are not counted.
- **The build checks them.** The page rendered from only those graphs must be the page rendered
  from all of them, byte for byte. When it is not, the build tries once more with what the rules
  read outside their traces too (a diagram's links among its terms, read untraced so a change of
  state does not lay it out again; a link into a node from another graph). Then with what is read
  over the whole graph: every graph that states a predicate a query reads with nothing else fixed
  (a table of every component class and its renderings), then one a rule matches open at both ends
  (the list of every shortcut), then one the query of a view evaluated for a node reads (a query's
  results shown); `rdf:type`, which nearly every graph states, never names graphs this way. Each try
  comes only when the one before does not make the page, so a page names the fewest graphs it can.
  When the last fails as well, the page names none: its client loads everything, and a click on it
  takes in at once every graph not in yet (#721). A live example's styles are compiled against
  the whole site's stylesheet in both renders, as the client has it. A page rendered in place after
  another (a Reference term after `/reference/`) names that page's graphs and those of what its views
  are bound to (the term: `boundGraphs` in `src/web/page-graphs.ts`), which its client finds the same way.
- **The page names them** in `<meta name="semblance-graphs">`: `ontology/<file>` for the
  framework's files, the site's own names (`demo/gallery/inputs.ttl`) for the rest. Each graph is
  a chunk of its own in the client build; with the plugin's `preload`, the page preloads those it
  names.
- **The client loads the rest when something shown needs it**, not all of it after the first page
  (`src/web/page-graphs.ts`, docs/RETENTION.md §6.5). The build writes one file beside the pages
  (`semblance-graphs.json`, `PAGE_GRAPHS_INDEX`): each distinct set of graphs as bits, each page's
  set, what each node a rule places needs (its class's graphs, and the graphs a node named across
  graphs is described in), and the graphs that declare stored state. After the first page the
  client loads those declaring graphs, so remembered state is restored as before. Then, after every
  change, it loads what the address now names (for a page rendered in place, what the page it
  follows names; every graph when the index does not name it), what each newly placed node needs,
  what shown views are bound to (`boundGraphs`), and every graph while something shown declares
  `ret:needs ret:AllGraphs` (the command palette, the components' Data group, whose specimens query
  the whole ontology). Graphs are taken in through the runtime in several changes
  (`sliceAddition`, `src/slices.ts`): what defines rules first, as one change, then a slice at a
  time, those the page shown needs first. Their rules join the running engine and are evaluated for
  what is shown, their reactions the bus, their remembered state is restored
  (`Persistence.restoreAdded`). Once the last of them has arrived (`runtime.arriving(false)`), what
  was evaluated before may have read what they add without declaring it (a class's slug), so it is
  evaluated again (`runtime.reread()`), a few foci of a rule at a time in idle time (`warm`). A page
  reached by a click is the page loaded directly, and loads only what it needs
  (`test/page-graphs.test.ts`, `test/deferred-graphs.test.ts`).
- **What reads the whole app declares it.** A component that lists across the app (a search, an
  index of every page, a palette of every command) reads graphs no page names, and with only the
  graphs pages name it would show part of its list. Declare it on the class, or on the node:
  `ex:SiteSearch ret:needs ret:AllGraphs .` Every graph is loaded while one is shown.
- **What it costs.** The index is 119 KB, 16 KB gzipped (1,507 nodes placed, 220 pages). After
  the first page and idle warming, the site uses 187 MB (JS 80 + WebAssembly 107, after a
  collection) where loading every graph used 261; a walk of every example twice ends at 244 MB
  (169 + 75), the second pass no higher than the first (#553). The live examples build once the
  ontology's text is fetched (they need the whole ontology, in stores of their own). Every engine
  reads each rule's query once (what it watches, whether its output is attributable), so a sandbox
  or a reload of the rules does not parse again what the page's engine parsed.
- **Where it runs.** The site's host (`demo/main.ts`) drives `PageGraphs`; `mount()` loads every
  graph it is given. A host of its own that serves a site's pages with their graphs wires the same
  class: the graphs by name, how to fetch and read one, the address, and whether a node is shown.
- **Ahead of need, by default.** Loaded only when needed, a page's graphs are taken in on the click
  that shows it: a parse and the change, 0.1 to 1.2 s on the site for a page whose graphs had not
  come. A site whose pages name their graphs should say how far ahead they come, on its memory
  budget: `ret:loadAhead ret:Near` at least (the graphs of what anticipation prepares, before it
  prepares it), and `ret:Eager` where memory allows (every graph in idle time after the first
  page; about 40 MB more on the site, and every first click as fast as a second). The host passes
  `bring` to `anticipate` (`PageGraphs.ahead`, `PageGraphs.takeAhead`), and for Eager takes
  `PageGraphs.missing()` in once the first page is quiet, as `demo/main.ts` does (docs/RETENTION.md
  §6.5, #712).

On semblance.dev a page names about 80 of the site's 189 graphs: 60% of the bytes. The shell reads
much of the rest itself (the taskbar lists every window, the theme menu every theme, the command
palette every command). On a throttled phone (Slow 4G, CPU slowed 4×, HTTP/2), the landing page is
interactive at 9.1 s instead of 9.8 s, an example's page at 9.3 s instead of 10.1 s, with the
first paint unchanged (1.8 s): it sends 1,085 KiB instead of 1,252 before it is interactive. The
rest followed in idle time, in slices (it was one task of about 2 s there, 0.4 s on a laptop); since
#553 it follows only as pages need it. With preloads, the graphs arrive earlier (interactive at 8.4 s) but
share the network with the stylesheet: the first paint waited until 4.5 s. Finer pieces than whole
files (a theme's name apart from its styles) would leave more for later.

The Vite plugin bundles the framework's ontology without its comments and indentation: the same
triples, 846 to 735 KiB gzipped. The examples' own Turtle is kept as written, because the site
shows it as their source.

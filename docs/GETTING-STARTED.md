# Getting started

Semblance describes an interface as an RDF graph: instances of component classes, wired to your
own vocabulary. Rules — SPARQL `CONSTRUCT`s — turn that graph into RDF/HTML, which is patched
into the DOM, kept up to date incrementally as the graph changes. Interaction becomes RDF events,
and reactions (more `CONSTRUCT`s) turn events into changes of the graph.

This guide builds a small app with one component of its own. The finished code is in
[`examples/hello`](../examples/hello); `npx vite --config examples/hello/vite.config.ts` runs it
from a checkout of this repository. On the site (<https://semblance.dev>, Docs → Getting started)
every step that shows Turtle is live: the source in an editor beside what it renders, re-rendered as
you type, with its reactions running. Docs → Recipes has more small examples; a few are
[below](#recipes).

## Install

From npm, in an empty folder (`npm init -y`) or your app's:

```bash
npm install @semblance-dev/semblance
npm install --save-dev vite
```

Node 22.12 or later (`engines`; the Package workflow checks 22 and 26). The package is compiled
JavaScript with its type declarations and its ontologies (Turtle). Its
default store, Semblance's own SPARQL engine, comes with it: `@semblance-dev/rdf-engine-wat`, a
dependency. The engine's other build, `@semblance-dev/rdf-engine-rust` (the same results, a larger
file), is an optional peer: install it only to use the `rust` store. The versions, and what changed in
each, are in the [changelog](../CHANGELOG.md) (0.x: a minor version may break;
[RELEASING.md](RELEASING.md)); to try work on `main` before it is released, `npm run pack:check --
--keep` in a checkout leaves the four tarballs to install.

In the browser the package is built into your app by your bundler. Today that bundler is
[Vite](https://vite.dev): the package finds its ontology files with `import.meta.glob`, and each
engine package its WebAssembly with `new URL(…, import.meta.url)`, which Vite resolves. Tell Vite not
to pre-bundle them (pre-bundling would skip those imports and break Oxigraph's WASM loader), but to
pre-bundle the Turtle parser, N3, which is CommonJS underneath. Add Semblance's plugin: it ships the
part of the ontology your app uses, and renders your pages beforehand.

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import { semblance } from '@semblance-dev/semblance/node'

export default defineConfig({
  optimizeDeps: {
    exclude: ['@semblance-dev/semblance', '@semblance-dev/rdf-engine-wat', '@semblance-dev/rdf-engine-rust', 'oxigraph'],
    include: ['@semblance-dev/semblance > n3'],
  },
  plugins: [semblance()],
})
```

The plugin reads your app's description, `semblance.config.ts`: its root, its graphs, and
`subset: true`, which ships only the part of Semblance's ontology the graphs use (the components,
their rules, styles and shapes) rather than all of it ([SUBSET.md](SUBSET.md)).

```ts
// semblance.config.ts
import { readFileSync } from 'node:fs'
import { defineSite } from '@semblance-dev/semblance/node'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

export default defineSite({
  root: 'https://example.org/hello#page',
  graphs: () => [read('app.ttl')],
  subset: true,
})
```

```ts
// env.d.ts: the plugin's module, for TypeScript
/// <reference types="vite/client" />
/// <reference types="@semblance-dev/semblance/virtual" />
```

A page has the wat engine. To offer the rust one too, install it and add it before the first store
(`mount`, `initWeb`, `openStore`); it becomes a chunk of its own, fetched only when a store of its
kind is made. In Node it is used once it is installed.

```ts
import { addEngine } from '@semblance-dev/semblance/web'

addEngine('rust', () => import('@semblance-dev/rdf-engine-rust'))
```

## A page

The whole interface is data. Put it in a Turtle file:

```turtle
# app.ttl
@prefix c: <https://semblance.dev/ns/component#> .
@prefix pos: <https://semblance.dev/ns/position#> .
@prefix tok: <https://semblance.dev/ns/token#> .
@prefix ex: <https://example.org/hello#> .

ex:page a c:Stack ; pos:direction pos:Column ; pos:gap tok:space-4 ; pos:inset tok:space-6 ;
    c:children ( ex:title ) .
ex:title a c:Heading ; c:level 1 ; c:label "Hello, Semblance" .
```

and mount it:

```html
<!-- index.html -->
<div id="app"></div>
<script type="module" src="./main.ts"></script>
```

```ts
// main.ts
import { mount } from '@semblance-dev/semblance/web'
import ontology from 'virtual:semblance/ontology'
import app from './app.ttl?raw'

await mount(document.getElementById('app')!, { root: 'https://example.org/hello#page', graphs: [app], ontology })
```

`mount` loads a store with the part of Semblance's ontology your app uses and your graphs, compiles
the theme into a stylesheet, projects `root` on screen, patches it into the element and routes the
element's events to reactions. Without `ontology` it loads the whole ontology (149 files, 704 KiB
gzipped, rather than 171 KiB for examples/hello); without the plugin, too. It returns the pieces (`store`, `runtime`, `projection`, `renderer`, `bus`)
for when you need more.

The browser host anchors open menus, calendars, typeahead lists and popover panels to their
controls and keeps them within the viewport. Their renderings say which control each panel opens
from (`data-sem-anchor`, the control's id; see the position layer); where available, native
popovers lift a shown panel above scrolling containers without moving its DOM, and other browsers
use fixed positioning. Scrolling and resizing update the placement; the graph continues to own
open and hidden state.

The components you can use, with live specimens and their ontology, are on the site's
[Components](https://semblance.dev/#components) page; [Reference](https://semblance.dev/#reference)
has every term.

## Find the component first

Semblance has over a hundred components, and they carry the keyboard, accessibility, languages, themes
and phone widths with them. Before you make one, or a table out of stacks and texts, go through what the
page must do and find each thing in [Using Semblance](USING.md): components by what they are for, how
they are wired to your data, and what to say instead of CSS. The installed package has it as
`guide/README.md`, with a page and an example for each component. Then let the tool look:

```bash
npx semblance check
```

It reports what has no effect (a term that does not exist, a shape not met, a grid with no rows) and
what a component already does: one restyled, a table or a dialog built by hand, a page inside an island.
`semblance build` says the same, shorter, when it is done, and fails on HTML of your own (in host code, in
a rule, in `index.html`) and on styles over the components.

## A component of your own

For what is your domain's own figure, and no component's.

A component is an OWL class under `sem:Component`, a rendering slot that targets it, and a rule
that implements the slot. Write the rule in SPARQL:

```turtle
# tally.ttl
ex:Tally a owl:Class ;
    rdfs:subClassOf sem:Component ;
    sem:slug "ex-tally" .          # becomes data-sem-c="ex-tally": prefix it, slugs are global
ex:unit a owl:DatatypeProperty ; rdfs:domain ex:Tally .

# HTML of your own needs a reason, or the build refuses it.
[] a um:Exception ; um:component ex:Tally ; um:because "It shows how a component of one's own is written." .

ex:TallyRendering a sem:Rendering ; sem:targets ex:Tally ; sem:stratum 0 .
ex:TallyRendering-sparql a sem:Rule ;
    sem:implements ex:TallyRendering ;
    sem:construct """
PREFIX ex: <https://example.org/hello#>
CONSTRUCT {
  ?root a rdfhtml:Div ; sem:renders $this ; rdfhtml:hasChild ?name, ?figure .
  ?name a rdfhtml:Span ; rdfhtml:class "ex-tally-label" ; rdfhtml:hasChild ?nameText ;
        ord:immediatelyPrecedes ?figure .
  ?nameText a rdfhtml:Text ; rdfhtml:data ?label .
  ?figure a rdfhtml:Strong ; rdfhtml:hasChild ?figureText .
  ?figureText a rdfhtml:Text ; rdfhtml:data ?shown .
}
WHERE {
  $this a ex:Tally ; c:label ?label .
  OPTIONAL { $this c:value ?value }
  OPTIONAL { $this ex:unit ?unit }
  BIND(CONCAT(STR(COALESCE(?value, 0)), IF(BOUND(?unit), CONCAT(" ", ?unit), "")) AS ?shown)
  BIND(IRI(CONCAT(STR($this), "/~root")) AS ?root)
  BIND(IRI(CONCAT(STR($this), "/~name")) AS ?name)
  BIND(IRI(CONCAT(STR($this), "/~name-text")) AS ?nameText)
  BIND(IRI(CONCAT(STR($this), "/~figure")) AS ?figure)
  BIND(IRI(CONCAT(STR($this), "/~figure-text")) AS ?figureText)
}""" .
```

The rule builds [RDF/HTML](https://ia2.dev/spec/rdf-html): elements and text nodes as resources.
Every node it makes is an IRI minted from the component (`<component>/~local`), never a blank
node, so a node keeps its identity across re-evaluation and its DOM element is reused. The
prefixes Semblance knows (`sem:`, `c:`, `rdfhtml:`, `ord:`, …) are declared for every query. Declare
your own in the query (`PREFIX ex: …`, as here), or once for every rule and reaction of the graph,
the SHACL way:

```turtle
ex:prefixes sh:declare [ sh:prefix "ex" ; sh:namespace "https://example.org/hello#"^^xsd:anyURI ] .
```

Use it like any other component, and load its file before the app:

```turtle
ex:cups a ex:Tally ; c:label "Coffee today" ; c:value 0 ; ex:unit "cups" .
ex:page c:children ( ex:title ex:cups ) .
```

```ts
import tally from './tally.ttl?raw'
await mount(element, { root: 'https://example.org/hello#page', graphs: [tally, app] })
```

Say what an instance must have with a SHACL shape — the shapes layer checks every instance and
outlines the ones that do not conform — and how it looks with style rules, which compile into
the stylesheet and follow every theme through tokens:

```turtle
ex:TallyShape a sh:NodeShape ; sh:targetClass ex:Tally ;
    sh:property [ sh:path c:label ; sh:minCount 1 ; sh:message "A tally needs a label (c:label)." ] .

[] a sty:StyleRule ; sty:appliesTo ex:Tally ;
    sty:declares [ sty:property "display" ; sty:raw "grid" ] , [ sty:property "gap" ; sty:token tok:space-1 ] .
[] a sty:StyleRule ; sty:appliesTo ex:Tally ; sty:part "> strong" ;
    sty:declares [ sty:property "font-size" ; sty:token tok:text-2xl ] .
```

[Building components](COMPONENTS.md) covers rules in depth: containers, lists, text output,
reactions, layers, performance and testing, and when (rarely) to write a rule as a function.

## State and reactions

The tally's value is a triple, and so is every component's state: a text field's `c:value`, a checkbox's `c:checked`, a page
switch's property of your app node. Events change it through reactions: a click on a button should add a cup. The button comes
with what it does, so add both: the button on the page, and a reaction for its click. A reaction names the
event class and its source, and says what to delete and what to insert, as `CONSTRUCT`s over
`$this` (the component) and `$event` (the event, with `beh:value`, `beh:checked`, `beh:node`):

```turtle
@prefix sty: <https://semblance.dev/ns/style#> .
@prefix beh: <https://semblance.dev/ns/behaviour#> .

ex:page c:children ( ex:title ex:cups ex:drink ) .
ex:drink a c:Button ; c:label "Have another" ; sty:intent sty:Primary .

# What a click on the button means: one more cup. Delete the old value, insert the new one.
ex:Drink a beh:Reaction ;
    beh:when beh:Click ; beh:source ex:drink ;
    beh:deletes """PREFIX ex: <https://example.org/hello#>
CONSTRUCT { ex:cups c:value ?n } WHERE { ex:cups c:value ?n }""" ;
    beh:inserts """PREFIX ex: <https://example.org/hello#>
CONSTRUCT { ex:cups c:value ?next } WHERE { ex:cups c:value ?n BIND(?n + 1 AS ?next) }""" .
```

Every matching reaction sees the graph as it was before the event; their deletions and
insertions are applied together as one change, and only what depends on that change is
re-evaluated and patched. Each event is also recorded, with the size of its change, in the change
log (`beh:ChangeLog`), which the site's Tools show.

## Recipes

Each of these is live on the site (Docs → Recipes). They declare `ex:` with `sh:declare` (above),
so their queries can use it.

**A field mirrored into a heading.** Typing is an event too (`beh:Input`); `$event beh:value` is what
the field holds now. The field's own reaction keeps its `c:value`; this one rewrites the heading:

```turtle
ex:greeting a c:Heading ; c:level 2 ; c:label "Hello, stranger" .
ex:name a c:TextField ; c:label "Your name" ; c:placeholder "Ada" .

ex:Mirror a beh:Reaction ;
    beh:when beh:Input ; beh:source ex:name ;
    beh:deletes """CONSTRUCT { ex:greeting c:label ?old } WHERE { ex:greeting c:label ?old }""" ;
    beh:inserts """CONSTRUCT { ex:greeting c:label ?greeting } WHERE {
  $event beh:value ?typed .
  BIND(CONCAT("Hello, ", IF(STRLEN(?typed) > 0, ?typed, "stranger")) AS ?greeting)
}""" .
```

**Save only what is valid.** A field points at a SHACL property shape (`val:validates`); a button
that `val:requires` it stays disabled until it conforms:

```turtle
ex:email a c:TextField ; c:label "Email" ; val:validates ex:EmailShape .
ex:save a c:Button ; c:label "Save" ; sty:intent sty:Primary ; val:requires ( ex:email ) .
ex:EmailShape a sh:PropertyShape ; sh:path c:value ; sh:minCount 1 ;
    sh:pattern "^[^@ ]+@[^@ ]+[.][^@ ]+$" ; sh:message "Enter an address like you@example.org." .
```

**A list bound to data.** `c:List` shows data items (`c:item`), sorted by one property, with a
checkbox for another. Adding mints a new item from the event; removing deletes the items and their
triples:

```turtle
ex:list a c:List ; c:label "Groceries" ; c:orderProperty ex:added ;
    c:labelProperty rdfs:label ; c:itemChecked ex:got ; c:item ex:bread , ex:milk .
ex:bread rdfs:label "Bread" ; ex:added 1 ; ex:got false .
ex:milk rdfs:label "Milk" ; ex:added 2 ; ex:got true .

ex:Clear a beh:Reaction ; beh:when beh:Click ; beh:source ex:clear ;
    beh:deletes """CONSTRUCT { ex:list c:item ?item . ?item ?p ?o }
WHERE { ex:list c:item ?item . ?item ex:got true ; ?p ?o }""" .
```

The others: a theme for part of a page (`sty:theme` on any component, written by a `c:Segmented`), a
component with a rendering per modality (`sem:modality mod:Screen` and `mod:Text`), and labels in the
viewer's language (an untagged source label plus `@uk`, `@de`, `@ar` translations).

## Rendering on the server

The same graph renders to HTML or text without a DOM:

```ts
import { MOD, Runtime, toHTML } from '@semblance-dev/semblance'
import { loadStore } from '@semblance-dev/semblance/node'

const store = loadStore('wat', tally, app)
const screen = new Runtime(store).project({ modality: MOD.Screen, roots: [page] })
const html = toHTML(screen.index, page)
```

To serve an app already rendered, describe it once as a site (`semblance.config.ts`, as in
`examples/hello`). Then `npx semblance build` renders every address of it into the build, each a
page the browser paints before any script runs, and `npx semblance serve` renders per request.
`mount()` takes the rendered page over without rendering it again. See [SSR.md](SSR.md).

The pages render from the same part of the ontology the client ships (`subset: true`): a
stylesheet a tenth the size of the whole one. What startup costs, step by step, is in
[SUBSET.md](SUBSET.md#startup).

## Graphs you do not trust

A graph written by a visitor or a model renders under a policy: pass it as `authored`, and it may
use the framework's components and your own, but not run script, embed another document or load
styles and images from elsewhere on its own. What is refused is left out and reported.

```ts
await mount(element, { root, graphs: [app], authored: [fromTheModel], onRefused: (e) => console.warn(e.message) })
```

[SAFETY.md](SAFETY.md) (and [Safe authoring](https://semblance.dev/docs/safety/) on the site, with a live
example) has what is allowed, how the check works, how to extend the policy, and a
Content Security Policy for the page.

## Stores

`mount` uses Semblance's own WebAssembly engine (`wat`, about 30 KB) when the build has it, else
`hybrid` (Oxigraph plus an in-memory index). `oxigraph` and `rust` (the same engine, built from
Rust) are there too; `n3` has no SPARQL and runs only function rules. Choose with `store`.

## Next

- [Building components](COMPONENTS.md): rules, reactions, layers, integrating with your app.
- [Semblance DevTools](DEVTOOLS.md): a Chrome DevTools panel for your app, and how to install it.
- [PERSISTENCE.md](../PERSISTENCE.md): remembering state (`per:Policy`).
- [IVM.md](IVM.md): maintained views over streams.
- [SAFETY.md](SAFETY.md): rendering graphs you do not trust, and a Content Security Policy.
- [MIGRATIONS.md](MIGRATIONS.md): moving your Turtle across framework versions, forward and back.
- The site, <https://semblance.dev>, is itself a Semblance app (`demo/app.ttl`); its Tools
  (⌘.) show the graph, the rules behind any element, the change log and a SPARQL workbench.

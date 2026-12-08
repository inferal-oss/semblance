# Shipping the part of the ontology an app uses

Semblance's ontology describes every component, layer, style and theme: about 4.6 MB of Turtle,
700 KiB gzipped. An app uses a part of it. `ontologySubset` (`src/subset.ts`) finds that part from
the app's graphs, and a site can ship only that (#383).

```ts
// semblance.config.ts
export default defineSite({
  root: 'https://example.org/hello#page',
  graphs: () => [read('tally.ttl'), read('app.ttl')],
  subset: true, // or { classes: [...] }: classes the host makes instances of itself
})
```

```ts
// main.ts
import ontology from 'virtual:semblance/ontology' // the Vite plugin's module
await mount(element, { root: 'https://example.org/hello#page', graphs: [tally, app], ontology })
```

With `subset`, the static build and the request handler render from a store of the subset (so the
built `semblance.css` has only its styles), and the client loads the plugin's module in place of
the whole ontology, which it then does not fetch. The module is a Jelly file of its own
(`assets/ontology-<hash>.jelly`, out of the JavaScript bundle; frames of 1,024 statements), and its
fetch starts as soon as the module is imported, beside the engine's. `mount` reads it frame by frame
as it arrives and yields to the page every 8 ms or so, so the page (server-rendered, already
painted) scrolls and takes clicks meanwhile; what was clicked is replayed at takeover. `mount` takes
the subset as Turtle too (`ontology: subset.turtle`), and the whole ontology without it, both read in
slices as well. Outside this repository, an app's TypeScript sees
the module with `/// <reference types="@semblance-dev/semblance/virtual" />`. In Node,
`appOntology(graphs)` returns the subset, and `loadStoreWithOntology(kind, subset.turtle, ...graphs)`
loads a store from it.

| | whole ontology | subset |
|---|---:|---:|
| examples/hello: ontology, gzipped | 704 KiB (149 files) | 171 KiB (one module) |
| examples/hello: stylesheet | 674 KiB | 54 KiB |
| examples/hello: before interactive, gzipped | about 1,180 KiB | about 570 KiB |
| a gallery page on its own: statements kept | | 23–38% |
| a live example: statements kept | | 22–31% |

## What is kept

The unit is a description: a named subject with every blank node it reaches (a blank node nothing
points at, as a `[] a sty:StyleRule`, is one of its own). What a description is about decides
whether it is kept:

- a rendering or a rule: the class it targets (`sem:targets`); a rule that implements a rendering
  or takes its query from another rule, what that one is about;
- a style rule: the classes it applies to (`sty:appliesTo`), and the theme it is narrowed to
  (`sty:when`); without `sty:appliesTo`, the classes whose slugs its selector needs;
- a shape: its `sh:targetClass`; a reaction: its `beh:sourceClass`;
- a class, or a theme: itself; an instance of component classes only: its classes.

A description about nothing (the core, the layers' vocabularies, tokens, phrases) is always kept;
one about something is kept when what it is about is reached. Reached, with every superclass:

- `sem:Component`, and the classes host code makes instances of (the viewer, provenance, rendered
  state, sources);
- the classes of the app's instances, and the component classes its data names;
- the component classes a kept rule or reaction may make instances of: those its `CONSTRUCT` or
  `INSERT` templates name (all those its text names, when a template types a node with a variable);
- any other class a kept rule or reaction names, and the classes of what is kept;
- the component classes a reached class names by a property of kinds (`rdfs:domain owl:Class`): a
  chart kind's points' class, `c:pointClass`, and its bars', `c:categoryClass`, which its plan mints
  by reading them;
- the themes the app names; all of them when it, or a kept rule, names `sty:theme` (a chooser of
  themes).

A class whose instances read the whole ontology says so with `sem:readsWholeOntology true` (the
Reference's tree and term overview, the SPARQL workbench); an app that reaches one ships all of it.
semblance.dev does.

## What is checked

`test/subset.test.ts` renders examples/hello, every page of the gallery (on its own, and in the
site's shell) and every live example from the whole ontology and from its subset: the HTML is the
same, byte for byte, through an interaction too, and the subset's stylesheet adds no rule and
loses none that selects an element on the page.

## Limits

- The subset is computed from the graphs the site description gives. Data that arrives later and
  makes instances of other component classes (a graph loaded at run time, a host effect) needs
  those classes named in `subset.classes`.
- A function rule (`sem:function`) is not read: what it makes is known from its SPARQL twin.
- Live examples on semblance.dev build their sandboxes over the whole ontology: their sources are
  edited in the page.

## Startup

What starting costs, step by step: `mount`'s performance marks (`sem:mount:*`, src/web/mount.ts),
read by `node scripts/ssr-load-profile.mjs --dist=examples/hello/dist` from a production build
(`npx vite build` in examples/hello), in headless Chrome, served with gzip as GitHub Pages serves it.
Medians of 5 runs, in ms; the phone is Lighthouse's Slow 4G with a 4× slower CPU. Measured on
2026-12-08 on a shared machine under heavy load (Apple silicon): read the differences, not the
absolute numbers.

examples/hello, rendered beforehand and taken over:

| | whole ontology | subset, Turtle in the bundle | subset, Jelly (now) |
|---|--:|--:|--:|
| transferred, KiB | 1,382 | 672 | 682 |
| scripts (fetch, parse, run), phone cold | 2,767 | 3,345 | 2,457 |
| engine and ontology fetched, phone cold | 6,626 | 649 | 977 |
| ontology and graphs read, desktop warm | 24 | 6 | 5 |
| ontology and graphs read, phone warm | 114 | 24 | 24 |
| ontology and graphs read, phone cold (with the Jelly's fetch) | 155 | 48 | 546 |
| first projection, desktop warm | 196 | 68 | 68 |
| first projection, phone warm | 851 | 283 | 324 |
| compile styles (the server's stylesheet is taken) | 0 | 0 | 0 |
| ready, desktop cold | 427 | 186 | 225 |
| ready, desktop warm | 307 | 106 | 96 |
| ready, phone cold | 10,772 | 4,633 | 4,647 |
| ready, phone warm | 1,319 | 437 | 493 |

- The subset is what pays: a third of the bytes, a quarter of the parse, a third of the first
  projection; on a phone, ready in 4.6 s rather than 10.8.
- Jelly does not read faster here: in the engine it reads in about two thirds of Turtle's time
  (8.8 ms rather than 13.9 for this subset in Node), which is a few milliseconds of a page's
  startup, and its gzipped bytes are about the Turtle's (202 KiB, 195). What it changes is where
  the time goes: the bundle is a third smaller, so the scripts run sooner, and the ontology is read
  in slices of a millisecond or two rather than in one task.
- The first projection is now most of the time to interactive: taking over server-rendered HTML
  projects the whole page again (#553, #254 are about graphs and pages in finer pieces).

semblance.dev (`npm run build`, the home page) does not mount with `mount` and reads the whole
ontology (`sem:readsWholeOntology`): its own phases are in `demo/main.ts`'s marks.

Its startup (`node scripts/ssr-load-profile.mjs --dist=dist`; desktop the median of three runs,
phone one run, on a loaded machine, so read the phone column as rough):

| ms | desktop cold | desktop warm | phone cold | phone warm |
|---|--:|--:|--:|--:|
| scripts (fetch, parse, run bundles) | 331 | 69 | 4,451 | 222 |
| engine wasm (fetch, compile) | 35 | 51 | 4,011 | 226 |
| ontology and graphs read | 24 | 16 | 120 | 77 |
| restore (persistence, address) | 25 | 18 | 88 | 61 |
| first projection | 427 | 352 | 1,777 | 1,659 |
| first contentful paint (the server's HTML) | 316 | 84 | 1,388 | 216 |
| ready | 859 | 546 | 10,724 | 2,304 |

The server's HTML is taken over (390 nodes adopted, none mismatched), so the page is painted long
before it is ready. Moving the site to the subset and `mount` is #553's and #254's ground: the
first projection, not the ontology, is what is left to make smaller.

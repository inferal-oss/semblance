# Building components

A component is vocabulary plus rules. The class says what it is, a SHACL shape says what an
instance must say, renderings say what it looks like as RDF/HTML, reactions say what its events
do, and style rules say how it looks in every theme. All of it is Turtle, loaded into the same
store as the app that uses it, and all of it can be queried — the site's Reference and Tools are
built that way.

Start with [Getting started](GETTING-STARTED.md) for the smallest complete example. On the site (<https://semblance.dev>, Docs → Building components) a component of this
shape, `ex:Avatar`, is live: edit its rule, shape or style rules and it renders again as you type.

Use `c:LinkedCard` when an entire non-interactive card should open a destination. It is a
`c:Link` whose body is a component: give it `c:to` or `c:href` and the card as `c:content`, and
optionally a `c:label` to name the link (otherwise its name is the card's text). Every link
property works on it (`c:external`, the spoken new-tab hint, `c:currentPage true` for
`aria-current="page"`), and every theme styles the card inside as a card. The screen rendering is
one link around the component; the text rendering gives the address after the content. Keep
buttons and other links outside that card.

`c:Board` can link a card's title and show more than its built-in tag and
person. Set `c:cardHref` to the property holding each item's address and
`c:cardContent` to the property holding a component to show between the
title and move controls. A card without an address keeps a plain title; a
card without content keeps the compact layout. Set `c:cardLocked` to a
boolean property to prevent moving selected items. This also removes their
move controls and drag handle; other cards on the board still move.

```turtle
ex:board a c:Board ; c:property ex:stage ; c:cardTitle rdfs:label ;
    c:cardHref ex:page ; c:cardContent ex:details ; c:cardLocked ex:locked ;
    c:card ex:one, ex:two .
ex:one ex:stage ex:Open ; rdfs:label "First task" ;
    ex:page "/tasks/one" ; ex:details ex:oneDetails .
ex:oneDetails a c:Text ; c:label "Due Friday" .
ex:two ex:stage ex:Open ; rdfs:label "Blocked task" ; ex:locked true .
```

`c:GanttChart` draws dated tasks from a maintained `sem:View` (also an `iv:View` with
`iv:materialize iv:Graph`, so its rows are graph data the SPARQL rules read). Each row may bind
`?task`, `?label`, `?start`, `?end`, `?baselineStart`, `?baselineEnd`, `?uncertainty` (the latest it
may end), `?dependsOn` (a predecessor's `?task`), `?milestone`, `?tone` (a `sty:Tone`) and `?href`
(http(s) or a path on the site); map other names with the `c:…Variable` properties. Dates are ISO
calendar days; a task may come in several rows, one per predecessor. Its plan rule mints one
`c:GanttTask` per task and a `c:TimeScale` of months; bars are placed by custom properties
(`--from`, `--to` against the scale's `--first`), so a moved scale re-renders no task, a changed
row re-renders its own task, and in a right-to-left language time runs right to left. Each task
says its dates in words, for screen readers and the Text modality. Today is `c:today`, else the
viewer's.

```turtle
ex:planView a sem:View , iv:View ; iv:materialize iv:Graph ; sem:select """PREFIX ex: <https://example.org/>
SELECT ?task ?label ?start ?end WHERE {
  ?task ex:start ?start ; ex:end ?end ; rdfs:label ?label
} ORDER BY ?start""" .
ex:plan a c:GanttChart ; c:label "Plan" ; c:view ex:planView .
```

Series charts draw a maintained view's rows in long form, a value (`c:valueVariable`) of a series
(`c:seriesVariable`, optional) for a category (`c:categoryVariable`): `c:AreaChart`, `c:ColumnChart`
(grouped, or `c:stacked true`), `c:ScatterChart` (an x, `c:xVariable`; bubbles with
`c:sizeVariable`), `c:PieChart` and `c:DonutChart`, `c:Histogram` (bins of `c:valueVariable`, about
`c:binCount`), `c:BoxPlot` (medians, quartiles and ranges), `c:Sparkline` (word-sized, for tiles
and table cells), and the faceted kinds: `c:BarChart` (horizontal stacked bars with totals, small multiples
by `c:facetVariable`) and `c:Heatmap` (series down, categories across, a cell per pair on a log ramp,
`c:flagVariable` outlining some), and `c:LineChart` (log values against numeric categories, log-log with
`c:logScale`, a `c:referenceLine "linear"`). A legend series with `c:axis c:SecondaryAxis` gets a second scale (`c:secondaryUnit`);
`c:annotation` draws a `c:Threshold` (`c:at`) or a `c:MarkedRange` (`c:fromValue`, `c:toValue`); a
legend item is a toggle that hides or shows its series (`c:hiddenSeries`). They share their parts: a
plan mints the series (the legend's items, `c:legend` to name and order them), the categories and a
point per series and category; a layout adds stack bases, the value scale (steps of 1, 2 or 5 × 10ⁿ)
and its ticks. The frame writes the scale as custom properties and each point its own values, so the
theme places the marks: a changed row re-renders its points, not the chart. A point is a list item
with its value in words and a tooltip; Tab reaches the chart and the arrow keys move between points.
As text, a series chart is its name and its points' words; bar charts and heatmaps write a line per
row (`c:saysRows`). A table column with `c:format "component"` holds the component its value names in
each cell, e.g. a row's sparkline.

```turtle
ex:sales a sem:View , iv:View ; iv:materialize iv:Graph ; sem:select """PREFIX ex: <https://example.org/>
SELECT ?month ?channel ?amount WHERE { ?s ex:month ?month ; ex:channel ?channel ; ex:amount ?amount ; ex:at ?at }
ORDER BY ?at""" .
ex:chart a c:ColumnChart ; c:label "Sales" ; c:view ex:sales ; c:categoryVariable "month" ;
  c:seriesVariable "channel" ; c:valueVariable "amount" ; c:unit "k€" ; c:stacked true .
```

`c:RdfEditor` shows an RDF document as structure, and edits it when `c:editable true`. The document
is the resources it lists (`c:entry`); each is a tree item with its predicates beside their objects,
and what nests is nested under where it is used: a blank node, a list, the reifiers of a statement
(RDF 1.2, `~ r {| … |}`), and any other IRI on its twisty. An object that is a resource of the
document jumps to it (`c:current`, so a `nav:Dimension` over it gives Back and Forward); a class or a
property goes to the Reference. `c:arrows` draws a `c:Connector` from links to their resources:
`c:ArrowsOff`, `c:ArrowsOn`, or `c:ArrowsCurrent`. A `c:Combobox` with `c:optionsFrom` the editor and
`c:property c:current` jumps among its resources; a `c:Segmented` over `c:arrows` switches the arrows.
Rows are components the rows above them mint, so an edit re-renders the rows of its subject, not the
document. Editing is reactions over the document, each one undoable change: Enter (or a double click)
puts a term in a field in its place, in Turtle (`"text"@uk`, `"1974"^^xsd:gYear`, `42`, `<iri>`,
`lib:term`; text without quotes keeps the literal's datatype and language), Shift+Enter adds an object
or a `predicate value` statement, Delete removes, Escape leaves a field. Which field is open is view
state (`beh:viewState`), which undo leaves alone. The Text modality is a Turtle-like outline.

With `c:validated true` each resource is checked against the SHACL shapes of its classes (the shapes
layer's own check, run member-wise over `c:entry` by `val:EntryShapes`, so an edit re-checks the
resource it changed); a value's problems show on its row, count problems on the predicate's, a
missing required predicate on the resource's, each label `aria-invalid` and described by them. An
adding field lists what the shapes expect, narrowed as you type: a missing required predicate
first, and a predicate with each value it fixes or allows (`sh:hasValue`, `sh:in`), which adds the
whole statement in one pick; on a predicate, its allowed values and the instances of its
`sh:class`. Tab wraps a value into a nested resource as its `rdf:value`, Shift+Tab moves a statement
up out of a nested resource, Alt+Up and Alt+Down move a list member, Shift+Enter on a list appends
to it, and a value's row drags onto another predicate or resource (the drag layer). For a large
document, `c:expandDepth 0` starts the resources closed (a row each until opened), and rows out of
view are not laid out. A list member drags to another member's place.

With `c:diff true` the editor is a diff viewer: from what the change log records of undoable
changes (`beh:asserted`, `beh:retracted`, undone ones left out), a statement whose earliest recorded
change added it, and that is there, is marked added; one whose earliest recorded change removed it,
and that is gone, is still shown where it was, struck, marked removed. Beside an editor of the same
document it shows what the edits there did; the home page's live todo shows its data with one. Its
renderings run only on rows that have `c:diff`, so an editor without it pays nothing. The Examples
page's "Editing a dataset" shows all of it.

```turtle
ex:editor a c:RdfEditor ; c:label "Library" ; c:entry ex:book , ex:author ; c:editable true ; c:arrows c:ArrowsCurrent .
ex:changes a c:RdfEditor ; c:label "What changed" ; c:entry ex:book , ex:author ; c:diff true .
ex:undo a c:Button , beh:Undoer ; c:label "Undo" .
```

For large documents, set `c:entryPageSize` to render only one page of
top-level resources. Set `c:page` on the editor to change pages. Page numbers
start at 1 and resources sort by IRI. Keep the document's `c:entry` statements
in the graph when changing pages. A page change costs the rows of the page, not
the size of the document. Links jump only to resources of the page, and arrows
join rows of the page. The editor has no pager of its own yet (#526): the
application writes `c:page`.

A `c:BlockEditor` shows a document of blocks (`c:of` a `blk:Document`): a tree in DoCo and the
Pattern Ontology, where containers hold blocks (`po:contains`) in a chain (`co:nextItem`)
and a text block's text is its `rdf:value` with standoff marks (`blk:Strong`, `blk:Link`, … each an
`oa:TextPositionSelector` with `oa:start` and `oa:end`). Every block type is a class that is also a
component: a text block class that names its element (`blk:element rdfhtml:Aside`) is rendered by the
shared rendering, any other brings its own. Documents render as semantic HTML and, in the Text
modality, as Markdown. [Block documents](BLOCKS.md) has the model and the design of the editor.

```turtle
ex:notes a c:BlockEditor ; c:label "Notes" ; c:of ex:doc .
ex:doc a blk:Document ; po:contains ex:h , ex:p .
ex:h a blk:Heading1 ; rdf:value "Plans" ; co:nextItem ex:p .
ex:p a blk:Paragraph ; rdf:value "Ship it." ; blk:mark [ a blk:Strong ; oa:start 0 ; oa:end 4 ] .
```

## SPARQL first; functions are the escape hatch

Every rendering is implemented by one or more `sem:Rule`s. A rule is either a SPARQL `CONSTRUCT`
(`sem:construct`) or a function registered under a name (`sem:function`). **Write the SPARQL
rule.** It is the implementation: it is data, so it is inspectable (turn any component over with
the Source layer, or open the Inspector), portable across stores, and part of the graph you can
query and reason over.

A function rule is two things, and only these:

- **An escape hatch**, for the rare step SPARQL cannot express well. Reach for a building block
  first: put the missing input in the graph (a precomputed value, a view maintained by
  [IVM](IVM.md)) so a SPARQL rule can read it.
- **An oracle.** A function twin of a SPARQL rule renders the identical HTML, faster in the
  browser, and the tests compare the two after every step. Disagreement is a bug in one of them.
  The twins also give performance tests a baseline.

The engine picks one implementation per rendering by preference (`prefer: 'sparql'`, the
default) and by what the store can run. Turning SPARQL off is a debugging tool, not a mode to
design for: a component without a SPARQL rule is incomplete.

## Anatomy

```turtle
ex:Tally a owl:Class ;                       # 1. the class
    rdfs:subClassOf sem:Component ;
    rdfs:comment "A figure (c:value) with its label (c:label) and unit (ex:unit)."@en ;
    sem:slug "ex-tally" .                    #    data-sem-c="ex-tally": globally unique, so prefix it

ex:TallyRendering a sem:Rendering ;          # 2. a rendering slot
    sem:targets ex:Tally ;
    sem:stratum 0 .                          #    components are stratum 0; layers run around them

ex:TallyRendering-sparql a sem:Rule ;        # 3. its implementation(s)
    sem:implements ex:TallyRendering ;
    sem:construct """CONSTRUCT { … } WHERE { $this a ex:Tally … }""" .

ex:TallyShape a sh:NodeShape ;               # 4. what an instance must say
    sh:targetClass ex:Tally ;
    sh:property [ sh:path c:label ; sh:minCount 1 ; sh:message "…" ] .

[] a sty:StyleRule ; sty:appliesTo ex:Tally ;  # 5. how it looks (tokens, so every theme applies)
    sty:declares [ sty:property "gap" ; sty:token tok:space-1 ] .
```

Reuse the shared properties where they fit — `c:label`, `c:value`, `c:help`, `c:icon`,
`c:disabled`, `c:children`, `c:content`, `c:controls` / `c:property` (a control bound to a
property of another node) — and the shared variant axes (`sty:tone`, `sty:emphasis`, `sty:size`),
which the style layer already turns into `data-sem-*` hooks for every component that has them.

A link (`c:Link`) goes to `c:href`, or to `c:to` (a resource; the navigation layer finds its
address). `c:currentPage true` marks the page being shown (`aria-current="page"`), and `c:count`
puts a number after the label, which `c:countLabel` spells out for screen readers. `c:NavLink` is
the same link drawn as a row of a site's navigation, like a `c:NavList` option; `c:NavList` itself
chooses a graph value rather than a page.

Capabilities are mixin classes: an instance that is also `c:Draggable`, `c:Flippable` or
`dnd:Draggable` gets that behaviour without its component knowing.

## Host-owned table cells

`c:Table` normally writes each SELECT value as text. Set `c:slotPrefix` on a `c:Column`
when an application needs to mount an interactive control in that column's cells:

```turtle
ex:actions a c:Column ;
    c:label "Actions" ;
    c:variable "name" ;
    c:slotPrefix "action-" ;
    c:slotVariable "id" ;
    c:sortable false .
```

Each row must bind `?id` to a unique, stable value. The cell becomes a host slot named
`action-` plus that value, which `DomRenderer.slot(name)` can find: the same host-owned slot
(`sem:slot`) as a `c:HostSlot` or a foreign island's mount ([FOREIGN.md](FOREIGN.md)), so the
patcher never touches what the host puts there. Semblance keeps the cell and its mounted content
when rows sort. A row with no bound value has an empty cell and no
slot. If `c:slotVariable` is absent, the slot key comes from `c:variable`. A host cell can
still sort by `c:variable`, independent of its slot key. Set `c:sortable false` for an
action column; otherwise column headers sort by default.
Text projection leaves host-owned cells empty because the host controls their content.

## Writing a rendering rule

A rendering rule runs once per instance (`$this`) and constructs RDF/HTML
([spec](https://ia2.dev/spec/rdf-html)):

- **Elements and text.** `?n a rdfhtml:Div` (any HTML element class), `rdfhtml:hasChild`,
  `?t a rdfhtml:Text ; rdfhtml:data "…"`. Attributes are `rdfhtml:class`, `rdfhtml:id`,
  `rdfhtml:type` and the like, or `rdfhtml:attribute [ rdfhtml:attributeName … ;
  rdfhtml:attributeValue … ]` as a minted node.
- **The root.** Exactly one node `sem:renders $this`. It is where the style hooks
  (`data-sem-c`, tone, size…) and the layers' decorations land.
- **Identity.** Mint every node from the focus: `BIND(IRI(CONCAT(STR($this), "/~label")) AS ?label)`.
  Never blank nodes. A minted IRI is stable across re-evaluation, so the DOM node is reused, and
  it doubles as the element's `id` for `label for`, `aria-labelledby` and `aria-describedby`.
- **Order.** Siblings are ordered with `co:nextItem` (or `ord:precedes`); an
  ambiguous order is an error. Member-wise siblings carry `sem:orderKey` and are sorted instead.
- **Optional parts.** Bind an optional node to `?none` (unbound) when its data is missing:
  `BIND(IF(BOUND(?icon), IRI(CONCAT(STR($this), "/~icon")), ?none) AS ?iconNode)`. Unbound
  variables drop the triples that use them.
- **Nested components.** A container puts the child *component* under its element:
  `?root rdfhtml:hasChild ?child` where `?child` is the component IRI (e.g. a member of
  `c:children`). The renderer substitutes the child's own root. The child renders itself.
- **Text modality.** A projection has a modality, `mod:Screen` or `mod:Text`. A rule that only
  applies to one says so with `sem:modality`; write one per modality the component makes sense in.
- **Prefixes.** Semblance's prefixes are declared for every query. Declare your own in the query, or
  once for every rule and reaction in the graph: `ex:prefixes sh:declare [ sh:prefix "ex" ;
  sh:namespace "https://example.org/x#"^^xsd:anyURI ]`.

Correlated sub-patterns are cheaper as `EXISTS { … }` inside `BIND(IF(…))` than as
`OPTIONAL` (some stores plan correlated `OPTIONAL`s as scans).

### What makes a rule re-run

Each (rule, focus) pair owns its output; the engine diffs outputs and patches only what changed.
A pair is dirty when the focus's own triples change, and also:

- `sem:follows c:of` — when the triples of the node the focus points at through `c:of` change
  (for components that show another node's data). A function rule's pair whose last evaluation
  read only through the context's trace (no `ctx.untraced`, no pattern without an IRI subject, no
  query it does not `follow`) is re-run by those reads alone: a followed node's change re-runs it
  only if it read that predicate there. The declaration still stands for its SPARQL twin and for
  pairs that read untraced;
- `sem:watches c:value` — narrows it: only these predicates make the focus dirty. It applies to
  the followed nodes' triples as well as the focus's own: a rule with both `sem:follows` and
  `sem:watches` must list every predicate of the followed node it reads (the workbench's result
  views watch only their query's text and run count, so the runtime's figures on that query
  node do not re-run them). A function rule's traced reads are not filtered: what it reads
  through the context re-runs it either way. A SPARQL rule without `sem:watches` watches the
  predicates its query names; a variable predicate it reads is watched as its focus names it -
  `$this c:property ?p . ?target ?p ?v` watches, per focus, the property that focus's
  `c:property` names (also along a path from the focus, among IRIs a `BIND`/`VALUES` chooses, or
  any predicate with a property, as `?p sty:hookAttribute ?name`). A variable predicate that can
  be unbound or anything where it is read makes the rule watch everything;
- `sem:watchesAnywhere key:shortcut` — a change to a triple with that predicate anywhere in the
  graph makes each focus of the rendering dirty: for a list of everything of a kind (every
  shortcut, every shape result), which reaches what it lists from no path of its focus. Keep its
  foci few: every such change re-runs them all;
- `sem:watchesStatements true` — the focus is a property and the rule reads the statements made
  with it on any node (`?s $this ?o`: `nav:Containment`, whose foci are the containment
  properties): adding or removing one makes that focus dirty;
- `sem:watchesManyValued l10n:pickedAs` — the rule reads, on any node, the statements made with
  each predicate that has that property, and says something only about a node with two values or
  more of one (`l10n:Terms`, on texts with translations). It is member-wise over those nodes
  (`$member`), which the engine keeps: a change in the input to such a node's values re-runs that
  node's pair, a text with one value replaced by another re-runs nothing, and a graph that arrives
  later, in slices or at once, costs the nodes it brings, in the change that brings them. What it
  says about a member is minted under its focus and names the member (`?node ?p $member`), so its
  SPARQL rule takes many members in one query;
- `sem:follows ( c:of [ sem:inverseVia ( c:inTree c:parentProperty ) ] )` — a path whose last
  step goes against a predicate named in the data: a triple `?child ?p ?node` makes dirty the
  foci that reach `?node` along the path's other steps and name `?p` along the given one (a tree's
  item hears the children pointing at its node through its tree's `c:parentProperty`). A
  `[ sem:inverse p ]` step does the same for a fixed `p`;
- `sem:requires c:icon` — the rule is skipped for a focus without that property;
- `sem:inputOnly true` — derived triples (other rules' output) do not re-trigger it;
- `sem:forEach c:item` — the rendering is member-wise: evaluated once per (focus, member), so
  adding or re-sorting one item touches only that item.

A graph loaded after start (`runtime.load(turtle)`, or any change that adds or removes a
`sem:Rule`, a `sem:Rendering` or a triple about one) brings its rules into the running engine as
enabling a layer does: they are evaluated for every focus they apply to, in their stratum, and the
bus answers its reactions; the site's pages load the graphs they need first this way and the rest
in idle time (docs/SSR.md, "Bytes"). A rule need not declare what only a late graph states, like a
class's slug: when they have all arrived (`runtime.arriving(false)`, or `runtime.reread()` after
`runtime.load`) what was evaluated before is evaluated again, once. So a rule must say the same when
evaluated again: it cannot go by its own output (`FILTER NOT EXISTS` on what it writes).

Strata only run upward: a rule that a higher stratum's output would make dirty again throws
"Stratification violation". A rule at a low stratum (say -15) targeting a component onto which a
higher layer (the dependency layer, -12) writes derived triples needs `sem:inputOnly true`, so
that those derived triples do not re-trigger it; otherwise move it to a stratum above the layer.

**Exact dependencies** (an engine option, `exactDependencies`, off by default; `SEMBLANCE_EXACT_DEPS=1`
turns it on for a test run): a SPARQL rule is re-run from its own patterns instead of what it
declares. Every triple pattern of its WHERE is a dependency; a changed triple is bound to the
patterns it matches and joined through the store toward `$this`, so the rule re-runs for exactly the
foci a solution can change for, and `sem:follows`, `sem:watches` and `sem:readsMinted` are ignored
for it (`sem:requires`, `sem:unless`, `sem:inputOnly` and `sem:forEach` still apply). A todo's
`ex:priority` changing then re-runs the list that sorts by it, not the item's rendering, which never
reads it. It costs a probe per rule a changed triple can reach (about 50 µs each today), which is
why it is not yet the default. Function rules keep their traced reads and the declarations above.

**A rule maintained as a view**: `iv:strategy iv:Incremental` on a SPARQL rule (or its rendering)
makes its query a maintained view partitioned by `$this` (docs/IVM.md): the engine reads each focus's
output from the view and is told which foci changed, so a change runs no query - for a rule that
aggregates over a collection per focus (a count, a ranking). The view is checked once against an
evaluation; a rule that reads a projection's derived graph (views cannot see it) is evaluated as
usual, with a warning.

A SPARQL rule pending for many foci runs once with `VALUES ?this { … }` when everything it
constructs hangs off `$this` or IRIs minted from it, so keep templates attributable.

### Strata and layers

Renderings run in strata: localization (-20) and validation (-10) before components (0), then
accessibility, keyboard and status (10), style hooks (20), debug and source (90+). A **layer** is
a set of renderings marked `sem:layer ex:MyLayer` and enabled per projection (`sem:enables` in
the graph, or `layers` in `mount`). Layers decorate what components render without the components
knowing: write a layer when the concern cuts across components (an audit outline, a privacy
mask, an analytics hook), not a flag on every component.

## Reactions

```turtle
ex:TallyReset a beh:Reaction ;
    beh:when beh:Click ;                 # beh:Click, beh:Input, beh:Change, beh:Focus, beh:Hover, …
    beh:sourceClass ex:Tally ;           # every instance (or beh:source ex:one for one instance)
    beh:deletes """CONSTRUCT { $this c:value ?v } WHERE { $this c:value ?v }""" ;
    beh:inserts """CONSTRUCT { $this c:value 0 } WHERE {}""" .
```

An event goes to the innermost component with a matching reaction. `$event` has `beh:value`
(the control's value), `beh:checked`, `beh:node` (the RDF/HTML node hit) and `beh:at`. All
matching reactions see the state before the event; their union is applied as one change and
recorded in the change log. Events marked `beh:recorded false` (hover, focus) are not logged.
Say what a reaction means for people with `ann:announces` (a toast and a live-region message).

Keyboard: `key:shortcut "mod+k"` on any component activates it by key; a class declares its
arrow-key pattern with `key:navigation` (roving focus for menus, tabs, trees).

A capability several components share is a **mixin class** with its own reactions: an instance
opts in by also having the class. `c:Pressable` flips `c:pressed`; `clip:Copier` copies a value
to the clipboard:

```turtle
ex:copy a c:IconButton , clip:Copier ;
    clip:copies ex:report ; clip:property c:markdown ; clip:format clip:Markdown ;
    c:label "Copy as Markdown"@en , "Копіювати як Markdown"@uk .
```

The click records a `clip:Request` in the graph; the clipboard effect (`Clipboard`, below) writes
it and reports back as an event (`clip:Copied`, `clip:CopyFailed`), so the button shows ✓ or ✕ for
a moment and a toast says what was copied. When the browser must act, the graph says what and a
host effect does it, the same way `beh:dueAt` becomes a timer.

Full screen is a fact, of two kinds: `ex:chart fs:fullscreen true` shows the component on the whole
screen (the browser's full screen), `ex:chart fs:fullViewport true` fills the browser window with it
(the page's top layer); retracting the fact puts it back. So a `c:Toggle` over the property, a
reaction, a `key:Command` or a rule can do it:

```turtle
ex:chartCard a c:Card ; c:label "Sales" ; c:content ex:chart ; c:actions ( ex:window ex:full ) .
ex:window a c:Toggle ; c:controls ex:chartCard ; c:property fs:fullViewport ; key:shortcut "w" .
ex:full a c:Toggle ; c:controls ex:chartCard ; c:property fs:fullscreen ; key:shortcut "f" .
```

Give a card `c:href` to link its title while keeping the rest of the card and its actions
independent. A resolved `nav:href` takes precedence when the navigation layer provides one.
The text rendering includes the destination after the title.

Put the toggles inside what they show, so they are still there. The fullscreen effect
(`Fullscreen`, below) asks the browser for full screen in the same task as the click or key press
(browsers want the person's activation); where it cannot (a sandbox, a refusal, no activation), it
fills the window instead (`fs:Maximized`). Either way the outcome comes back as an event
(`fs:Entered`), and when the browser leaves on its own, or Esc is pressed, `fs:Exited` retracts the
facts. With both facts, full screen wins. A class that is `fs:Fullscreenable` draws both toggles of
its own (source views, walkthrough diagrams, live examples); `fs:part` names the part it shows when
that is not its root.

## Validation and shapes

Two kinds of SHACL, both data:

- **Component shapes** (`sh:targetClass ex:Tally`) say what a well-formed instance is. The shapes
  layer records `sh:ValidationResult`s, outlines offenders and lists them in `c:ShapeReport`.
- **Input validation**: a field points at a property shape (`val:validates`); the validation layer
  derives `c:error` (which fields render) and disables buttons whose `val:requires` fields are
  invalid. Messages are `sh:message`, language-tagged.

A shape describes; it does not guard. A trusted projection still renders what a shape flags (a
`c:Link` whose `c:href` is `javascript:`); keeping that out of a graph you do not trust is the
safety policy's job ([SAFETY.md](SAFETY.md)).

## Styling

`sty:StyleRule`s compile into cascade layers (tokens, hooks, components, variants, intents).
`sty:appliesTo` a class styles its instances and subclasses; `sty:part` narrows to a selector
inside the component; `sty:when` narrows to a variant value or a theme. Use tokens
(`sty:token tok:…`) rather than raw values so themes, contrast, density and dark mode apply.
Structural themes (Classic, Tracker, Doodle…) add their own rules under `sty:when <theme>`; check
a new component in them.

Layout is the position layer's vocabulary (`pos:direction`, `pos:layout`, `pos:gap`…), exposed as
hooks in the lowest cascade layer: a component's own rule that sets the same property wins, so a
component defers to a hook it should not override with a `sty:state` such as
`:not([data-sem-direction])` (as `c:Surface` does). Two layouts make parts line up across siblings:

- **Rows that share columns.** A container declares its column tracks (a `pos:Layout` with
  `grid-template-columns`) and each row says `pos:layout pos:Subgrid`. A field in such a row (a
  class with `pos:rowParts`: a text field, a choice, a date) lines up part by part as in a row of
  fields (`pos:FieldRow`): it takes the row's own tracks (label, control, help, error) and the
  row's other cells, a tag or a unit or a button, sit in the control track, centred on the control
  rather than on the label and control together (#518). A field's parts go in their tracks by role
  (`data-sem-part`), so a field without a label still has its control in the control track. In a
  `pos:FieldRow` a child that is not a field goes in a cell of its own (`c:Stack` mints it), which
  takes a line's four tracks as a field does and holds it in the control track, so on a phone, where
  the row wraps, a button sits beside the control of the line it lands on and never under another
  item (#522). Style such an item as `[data-sem-layout=field-row] > :not([data-sem-c]) > …`.
- **Columns whose parts line up.** A container says `pos:layout pos:AlignedColumns` (or is any grid
  of columns, such as a `c:Grid`, that says it): each child with parts takes its rows from it
  (`pos:rows pos:RowSubgrid`) and spans one row per part (`pos:rowSpan`). Both are derived, before the
  components render: the parts are a child's `c:children`, or what its class declares
  (`c:Card pos:rowParts 2`: a header and a body). So the tallest heading sets the heading row for all
  the columns on a line, and their bodies start together; where columns wrap (a phone) each line has
  rows of its own. A component whose style lays out its own parts must defer to the span
  (`:not([data-sem-row-span])`, as `c:Card` does), and should place optional parts in fixed rows
  (`c:TermCard`), so that a missing part does not shift the next one up a row. A rendering that mints
  components into a grid of its own says both properties on them (`c:TermMembers`).

## Localization

Labels are language-tagged literals (`c:label "Save"@en , "Зберегти"@uk`); the localization layer
picks the viewer's language into `l10n:label`, which rules read before `c:label`. Untagged
literals are the fallback. RTL languages flip the page.

Numbers are written in the viewer's locale: the engine states it on the viewer as
`l10n:formatLocale` (its first language the host's `Intl` knows, else `en-US`), and a SPARQL rule
passes it to `sx:formatNumber` (`rdf-engine/EXTENSIONS.md`), with `sem:needsExtension sx:Locale`
on the rule; its function twin calls `formatLocale(ctx.languages)` for the same tag:

```sparql
?viewer l10n:formatLocale ?locale .
BIND(sx:formatNumber(xsd:double(STR(?value)), ?locale, "maximumFractionDigits=2") AS ?shown)
```

A number shown or written to an attribute as it is takes its canonical text, not the store's:
`STR` of `"1.50"^^xsd:decimal` is `1.50` on a store that keeps the lexical form and `1.5` on one that
keeps the value (Oxigraph). Cast it, `IF(isNumeric(?v), xsd:string(?v), STR(?v))`, and call
`numberText` (`src/rdf.ts`) in the function twin; `test/number-text.test.ts` renders them on every store.

Lists in the viewer's collation are placed by order keys: `sx:sortKey(?label, ?locale)` (case
folded, accents stripped) as a `sem:orderKey`, since a CONSTRUCT cannot rank rows by
`localeCompare`; the function twin computes the same key (`sortKey` from
`rdf-engine/host/intl.ts`) instead of sorting, and rows are keyed by what they show, not by their
position.

## Outlines

To show which parts a page is made of, name components and switch outlines on around them
(`ontology/layers/outline.ttl`). `ol:label` on any component names it (language-tagged like
`c:label`, and picked in the viewer's language the same way); a component whose `ol:shows` is true outlines every named component inside it, dashed in
the accent, with the name in a tag on its top edge at the inline start (so it mirrors right to left):

```turtle
ui:report a c:Stack ; ol:shows true ; c:children ( ui:title ui:figures ) .
ui:title a c:Heading ; c:label "Weekly report" ; ol:label "title" , "заголовок"@uk .
ui:outlines a c:ToggleSwitch ; c:label "Show outlines" ; c:controls ui:report ; c:property ol:shows .
```

The names land on the roots as `data-sem-outline`, the switch as `data-sem-outlines="shown"`, and
the style does the rest: an `outline` and an absolutely positioned `::before`, so nothing moves
when outlines turn on, and the tag's text is not part of the component's accessible name. A root
that is a replaced element (`<input>`, `<img>`) has no `::before`: name a component around it. A
layer can give a whole class a name to fall back on, `ol:defaultLabel`, derived below the
components and shown only where there is no `ol:label`: an island is named by what it mounts
([FOREIGN.md](FOREIGN.md)). The Layers page of the gallery has a specimen.

## Testing a component

- **Render and interact** through events, as a person would: mount the graph in linkedom (see
  `test/hello-example.test.ts` and `test/harness.ts`), fire DOM events, check the DOM and the graph.
- **Parity**: when a rendering has a function twin, render with `prefer: 'sparql'` and
  `prefer: 'function'` and require identical HTML, after every step.
- **Cost**: count rule runs and DOM operations per interaction (`engine.stats`, `renderer.ops`) and
  bound them; they must not grow with the size of the data (`test/cost.test.ts`).
- **Shapes**: a well-formed instance has no violations; a malformed one has the one you expect.

## Integrating with your app

`mount` (from `@semblance-dev/semblance/web`) is the short way. The pieces it wires, for when you
need them yourself:

```ts
import { compileStyles, EventBus, MOD, Runtime } from '@semblance-dev/semblance'
import { DomRenderer, initWeb, loadStore } from '@semblance-dev/semblance/web'

await initWeb('wat')
const store = loadStore('wat', components, app)       // Semblance's ontology + yours
const runtime = new Runtime(store)                      // one graph, many projections
const screen = runtime.project({ modality: MOD.Screen, layers, roots: [root] })
const sheet = new CSSStyleSheet()                       // the theme, compiled from the graph
sheet.replaceSync(compileStyles(store))
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
const renderer = new DomRenderer(screen.index, element, root)
renderer.flush()
new EventBus(runtime, screen).attach(renderer, () => renderer.flush())
```

- **Your data in, your data out.** Change the graph with `runtime.apply({ add, remove })` (quads),
  or several changes as one tick with `runtime.transaction(() => …)`, then `flush()`. Read it with
  `store.match` or `store.select`. Keep domain data in your own vocabulary and point components at
  it (`c:of`, `c:controls` / `c:property`, `c:item`), so the same data can be shown many ways.
- **Several projections.** `runtime.project` again with another root or modality (a Text
  projection for a terminal or an accessibility summary); every change reaches all of them once.
- **Embedding.** Mount several roots into several elements of an existing page; or place an
  unstyled `c:HostSlot` inside a layout, name it with `c:slot`, and mount existing application
  content into `renderer.slot(name)`. Use `c:ProjectionView` for a styled inspection surface.
- **Server-side.** `loadStore` from `@semblance-dev/semblance/node`, project, `toHTML` / `toText`.
- **Serving the stylesheet yourself.** `mount` compiles the theme from the graph and adopts it, which
  restyles the page once it runs. To have the styles from the first paint, compile them ahead
  (`compileStyles(store)` over the same ontology, theme and app graphs, or the `semblance.css` that
  `semblance build` writes) and link them with the `data-sem-styles` attribute:
  `<link rel="stylesheet" href="/semblance.css" data-sem-styles>`. A document with a
  `[data-sem-styles]` element is taken as styled: `mount` compiles and adopts nothing, and `unmount`
  leaves the stylesheet in place. (Server-rendered pages get the attribute from `renderDocument`.)
  Recompile it whenever those graphs change, since nothing checks that it matches them.
- **Remembering state.** `per:Policy` nodes say what to keep where; attach `Persistence` with
  storage backends before the first projection ([PERSISTENCE.md](../PERSISTENCE.md)).
- **The address.** `nav:Location` and `nav:Dimension`s say which state lives in the URL;
  attach `Navigation` and links can point at resources (`c:to`) instead of addresses.
- **Menu destinations.** A `c:MenuItem` with `c:href` or resolved `nav:href` renders an anchor
  with `role="menuitem"`. An item without a destination renders a button. `c:disabled true`
  keeps a destination item as a disabled button, so it cannot navigate. The menu's choice
  reaction still closes it when an enabled item is chosen.
- **Things due later, the clipboard.** Attach a `Scheduler` (`beh:dueAt` becomes a `beh:Due`
  event) and a `Clipboard` (a `clip:Request` is written with `navigator.clipboard`, or a stand-in
  you pass, e.g. in tests); both report back as events on the bus.
- **Graphs you do not trust.** A graph from a person, a page or a model goes in `mount`'s
  `authored`, not `graphs`: the projection and the stylesheet then render under the `safe:Authored`
  policy, read from your own graphs, and what it refuses is reported to `onRefused`. Wiring by hand,
  pass `policy: authoredPolicy(trustedStore)` to `runtime.project` and `compileStyles`. How it works,
  extending the policy and a Content Security Policy to go with it: [SAFETY.md](SAFETY.md).
- **Text diffs.** A `c:DiffView` names an ordered `c:items` list of `c:DiffLine`s. Each line has
  `c:value` with no leading diff sign and `c:diffKind` set to `c:DiffAdded`, `c:DiffRemoved`, or
  `c:DiffContext`. The view supplies the sign, theme colors, and a text projection. It is for
  source text and other ordered lines; `c:RdfEditor` has its own statement diff mode.
- **Files.** A `c:FileDrop` asks for the system picker (a `file:Pick`) and receives files dropped on
  its zone; `Files` (`src/files.ts`) performs both and reports each file as events, offered to the
  drop so its shape decides (`file:Added`, `file:Refusal`). It uploads each accepted file at once when
  the drop says where: `file:uploadTo` (an HTTP POST of a form with the file; `send` replaces it) or
  `file:handler`, the name of a handler you give it, which reports progress and is aborted when the
  file is removed. File contents never enter the graph: read them with `files.fileOf(fileIri)`.
  An upload goes only to the page's own origin or one the host lists (`uploadOrigins`); elsewhere it
  fails with the reason ([SAFETY.md](SAFETY.md)).
  `mount` attaches it (options: `files: { handlers, send, picker, uploadOrigins }`, or `false`); wiring by hand,
  `new Files(bus, { handlers, onHandled: () => renderer.flush() }).attach(renderer)`. Tests pass a
  stand-in `picker` and handlers (`test/harness.ts`).

  ```ts
  const app = await mount(element, {
    root, graphs: [myApp],
    files: { handlers: { documents: async (file, { onProgress, signal }) => {
      await myUpload(file as File, { onProgress, signal })   // resolve: uploaded; reject: why it failed
      return { location: '/documents/' + file.name }
    } } },
  })
  ```
- **Full screen.** `mount` attaches the fullscreen effect (option `fullscreen`, or `false`); wiring
  by hand, attach `Fullscreen` with how to find a rendered element (`renderer.nodeOf`):
  `fs:fullscreen true` is shown with the document's Fullscreen API (the window filled where it is
  refused), `fs:fullViewport true` fills the window; pass `host` (a stand-in in tests, `null` for
  no Fullscreen API at all).
- **Foreign components.** A web component, a framework component or a vanilla widget (a chart, a map,
  an editor) is an island: a subclass of `ext:Island` that says what to mount (`ext:adapter`, with
  `ext:tag` or `ext:widget`, and `ext:module` for a loader the host registered), which of an instance's
  properties are its inputs (`ext:input`: a name, `ext:from`, optionally `ext:through c:of` and
  `ext:as ext:Attribute`) and which of its events are outputs (`ext:output`: `ext:on`, `ext:emits` an
  event class, `ext:path` into the payload). The island's rendering puts the inputs' current values on a
  host-owned slot, so an input changes only when its triples do; `mount` attaches the islands effect,
  which mounts the component there, pushes changed inputs (a value the component already has is not
  written again) and emits its outputs as events for ordinary reactions. Register what the graph names:
  `mount(el, { widgets: { chart }, modules: { 'shoelace/rating': () => import(url) } })`. Theme it by
  mapping tokens onto its documented custom properties with a style rule. See [FOREIGN.md](FOREIGN.md)
  and the site's Coffee tasting example (Shoelace, Chart.js, Leaflet and flatpickr from a CDN).

- **Files kept in the browser.** Any drop target can take files from outside the page: make it a
  `file:Receiver` (a `c:FileDrop` is one; a `c:Tree , dnd:DropTarget , file:Receiver` takes them into
  the folder they are dropped on, by `dnd:members`), and the same shapes decide them as decide its
  drags. Give it `file:keepIn` a `file:Store` and `Files` keeps each accepted file in IndexedDB
  (`keep`: a `FileStoreBackend`; `memoryFileStore()` in tests), makes a small WebP preview of images
  (`thumbnail`: in a worker with `workerThumbnails(() => new Worker(...thumbnail.worker.ts...))`, a
  stand-in in tests), and frees the bytes when the file's node goes (`file:keptIn` removed). The
  graph keeps names, sizes and handles; what holds only in this page - `file:preview` and `file:url`
  (object URLs) and each store's `file:usedBytes` / `file:usedFiles` - is in the files graph
  (`FILES_GRAPH`), rebuilt from storage at load (`await files.ready`). A store's cap is SHACL on it,
  and a file that would pass it is refused with the shape's message (never by throwing older files
  away). Show previews with a grid column `c:cellAs c:ImageCell` or a `c:ImageView` (the image
  itself: `c:payloadProperty file:url`); remember the files' nodes with a `per:Policy` in
  `per:Database` so they survive a reload with their bytes. The File explorer example does all of it.

  ```turtle
  ex:store a file:Store .
  ex:Cap a sh:NodeShape ; sh:targetNode ex:store ;
      sh:property [ sh:path file:usedBytes ; sh:maxInclusive 25000000 ; sh:message "Up to 25 MB here." ] .
  ex:folders a c:Tree , dnd:DropTarget , file:Receiver ; dnd:members ex:contains ; file:keepIn ex:store ; ...
  ```
- **Connectors.** A `c:Connector` (an arrow `c:from` one component `c:to` another) is drawn by a
  host effect that measures its ends: `mount` attaches it; wiring by hand, call
  `attachConnectors(element)` (`@semblance-dev/semblance/web`). It does nothing while the page has no
  connector, at most one frame's work per frame otherwise, and never writes geometry into the graph.
- **Swiped tracks.** A gallery's carousel and a lightbox scroll on snap points (`data-sem-snap`): a
  host effect brings the item the graph calls current (`data-sem-current`) into view and reports
  where a swipe came to rest as an unrecorded `c:Snapped` event. `mount` attaches it; by hand,
  `attachSnaps(element)` (`@semblance-dev/semblance/web`).
- **Rendered state.** What the page knows about a component and the graph does not (where it is,
  whether it is on screen or overlaps another, focus, hover, scroll, open) is written to the graph
  for the components that ask (`rnd:observes`); see [Rendered state](#rendered-state) below.
- **Idle work.** Call `runtime.warm(ms)` in idle time so hidden views are ready before they are
  shown; `sem:warm sem:Eager | sem:OnIntent` says which. A step costs about its budget, not the
  whole of what it set off: what it leaves waits for the next, whole components at a time. Once the
  page is quiet, `anticipate(runtime)` (`src/intent.ts`) prepares what choices would show, with no
  pointing first (a tap): `sem:anticipates true` on a choice prepares every option (a site's
  sections), `sem:anticipatesNear n` the options up to `n` places from the chosen one while the
  choice is shown, following it (a section's own pages); the nearest go first, across choices.
- **Live examples.** `c:LiveExample` shows Turtle (code editors, `c:CodeEditor` with `c:language
  "turtle"`) beside what it renders, each in a sandbox of its own: attach `Sandboxes`
  (`src/sandbox.ts`) with a store loader and call `sync()` after each flush. It mounts a sandbox in an
  example's slot when it is shown, rebuilds it when typing pauses, and writes back
  `c:sandboxState`, `c:problem` and `c:renderTime`; the site's Docs are built with it. A sandbox it
  drops (rebuilt, unmounted, a build that failed) releases its runtime and store
  (`Runtime.dispose()`, `GraphStore.dispose()`); `dispose()` stops them all, cancelling the
  rebuilds waiting for typing to pause, so nothing runs against a released store.

### Message bodies

`c:MessageList` reads ActivityStreams notes through `c:item`. A note's `as:content` is plain
text. To show a component in the message body, point `c:content` at its IRI:

```turtle
ex:thread a c:MessageList ; c:label "Review" ; c:item ex:note .
ex:note a as:Note ; as:attributedTo ex:author ;
    as:published "2024-05-14T10:06:00Z"^^xsd:dateTime ;
    as:content "Review the attached item." ; c:content ex:body .
ex:body a c:Stack ; c:children ( ex:text ex:reviewed ) .
ex:text a c:Text ; c:label "Review the attached item." .
ex:reviewed a c:ToggleSwitch ; c:label "Reviewed" ; c:checked false .
```

Screen prefers the component body when both properties are present. Text prefers `as:content`
as a summary; without it, Text renders the component after the author and timestamp. A pending
message keeps its typing indicator until publication, even if a component body is already set.

A body can also be a `c:HostSlot`. Put the existing application's rich content into the named
slot through `renderer.slot(name)`. Stable message and body IRIs let the renderer retain that
content, including drafts and focus, when other messages are inserted. Keep those IRIs stable
when updating the graph with `runtime.apply`.

### Byte layouts

`c:ByteLayout` draws ordered binary fields in Screen and lists them with offsets and sizes in
Text. Supply one caption and one label per field. The field indices are consecutive integers
starting at 0. Fields and brackets are IRIs: each is drawn member-wise (`sem:forEach`), so a change
to one field re-renders that field alone. Marks can be blank nodes.

```turtle
ex:header a c:ByteLayout ; c:label "Record header" ; c:byteExtent 6 ;
    c:byteLayoutStyle c:ByteRuler ;
    c:byteField ex:length , ex:identifier ;
    c:byteSpan ex:header-span .
ex:length c:byteIndex 0 ; c:label "Length" ; c:byteOffset 0 ;
    c:byteLength 2 ; c:byteEncoding "uint16 LE" .
ex:identifier c:byteIndex 1 ; c:label "Identifier" ; c:byteOffset 2 ;
    c:byteLength 4 ; c:byteEmphasis true ;
    c:byteMark [ c:byteOffset 3 ; c:byteLength 2 ] .
ex:header-span c:firstByteIndex 0 ; c:lastByteIndex 1 ; c:label "Header" .
```

With `c:byteExtent`, fields use proportional widths and each field needs an offset and length
inside the extent. Omit the extent for a schematic with equal-width fields. In a schematic,
omit a field's length to show it as variable and use `c:byteSizeLabel` to describe its size.
Marks use the same offset origin as their enclosing field. Span indices are inclusive.
`c:byteAxisLabel` optionally names the offset origin. Choose `c:ByteRuler` (default),
`c:ByteRecord` (separate rounded fields), or `c:ByteOutline` (monochrome outlines).
The gallery uses `c:Segmented` to change the style in RDF. Set `c:byteWrap true` on a schematic (no
`c:byteExtent`) to let its fields flow onto as many rows as its column needs. It is then drawn in HTML
rather than as one SVG strip: a grid whose columns are at least one field's drawing width, where each
field spans three of the grid's rows (its offsets, its box, its brackets), so the fields of a row share
their height and long labels wrap at their regular size. A bracket is drawn in segments, one in each
field it covers, closed at its first and last field and open where a row ends; its label is under its
first field. Nothing is measured: the page breaks the rows, and the server's HTML is the final layout.
A to-scale layout stays one scrollable strip, with `c:byteWrap` or without.

A field of a wrapping schematic can hold another `c:ByteLayout` with `c:byteDetail`: the field takes a
row of its own and grows with what is in it. The nested layout has its own offset origin and
appearance, and wraps or not as it says. Give each nested layout one containing field; nesting can go
on across levels, and a detail that leads back to its own layout is not drawn. In Text, the nested
layout's lines follow its field's line.

```turtle
ex:directory a c:ByteLayout ; c:label "Root directory" ; c:byteWrap true ;
  c:byteField ex:count, ex:entries .
ex:count c:byteIndex 0 ; c:label "Block count" ; c:byteOffset 0 ; c:byteLength 4 .
ex:entries c:byteIndex 1 ; c:label "Block entries" ; c:byteOffset 4 ;
  c:byteDetail ex:entry .
ex:entry a c:ByteLayout ; c:label "Directory entry" ; c:byteWrap true ;
  c:byteField ex:offset, ex:length .
ex:offset c:byteIndex 0 ; c:label "Block offset" ; c:byteOffset 0 ; c:byteLength 8 .
ex:length c:byteIndex 1 ; c:label "Block length" ; c:byteOffset 8 ; c:byteLength 4 .
```

The diagram is a figure named by its caption; its fields are a list whose items are named by their
Text line (`@4 · ChunkSize · uint32 LE · 4 B`, the unit from `c:BytesPhrase` in the viewer's
language). Offsets run left to right in every language, as in a hex dump: in a right-to-left page the
diagram is not mirrored, and when it is wider than its column it scrolls from byte 0.

### Description list values

Explicit `c:DescriptionList` items can supply a component through `c:content`, including a link,
another description list, an interactive control or a `c:HostSlot`:

```turtle
ex:facts a c:DescriptionList ; c:items ( ex:review ) .
ex:review c:label "Review" ; c:value "Review summary" ; c:content ex:body .
ex:body a c:Stack ; c:children ( ex:note ex:approved ) .
ex:note a c:Text ; c:label "Check the attached item." .
ex:approved a c:ToggleSwitch ; c:label "Approved" ; c:checked false .
```

Screen prefers the component value, as a message body does. Text uses `c:value` as a summary when it is present; omit
the summary to render the component in Text too, including its current control state. Existing
text values, field and entry modes, units and locale formatting keep their behavior.

Keep item and content IRIs stable when changing the list. A host slot inside a value then keeps
its DOM and drafts when another item is inserted or the list is reordered.

### Options a control presents its own way

A control over options (`c:Segmented`, and so `c:NavList` and `c:ThemeSwitcher`; `c:RadioGroup`;
`c:Choice`; `c:Chips`: each a `c:OptionControl`) shows every option of its property as the option
says (its label, symbol, comment). When one control should show one of them otherwise, it says so with
`c:presents`, a `c:OptionPresentation` naming the `c:option`:

```turtle
ex:backendPicker a c:Segmented ; c:controls ex:run ; c:property ex:backend ;
    c:presents [ c:option ex:kvm ; c:disabled true ; c:reason "KVM needs a Linux host" ] ,
               [ c:option ex:hvf ; c:label "HVF (Apple)" ; c:tooltip "Hypervisor.framework" ] .
```

The presentation belongs to the control and the option together: an option is an individual of the
property's range, shared by every control over it, so another control may still offer it as it is.
What a presentation can say:

| term | what the control does |
|---|---|
| `c:disabled true` | Shown, not to be chosen: `c:Select`, `c:Pick` and `c:ChipsToggle` refuse it, by click, key, the compact picker or a change. |
| `c:reason` | Why it is disabled (else "Unavailable", `c:UnavailablePhrase`). |
| `c:label` | Its label in this control, in place of its own. |
| `c:help` | Its description in this control. |
| `c:tooltip` | What hovering or focusing it shows. |
| `sem:symbol` | Its symbol in this control, where the control shows symbols (`c:Segmented`). |

How each control shows it:

- **Buttons** (`c:Segmented`, `c:NavList`, `c:ThemeSwitcher`, `c:Chips`): a disabled option keeps its
  place and its tab stop, dimmed, with `aria-disabled="true"` (never `disabled`, so it can say why);
  arrow keys focus it without choosing it; on a navigating control its button does not submit.
  Hovering or focusing an option shows its reason when disabled, else its tooltip, else its help
  (`sem:tooltip`: also its `aria-description`).
- **Native radios** (`c:RadioGroup`): a disabled option is a disabled radio, which a browser keeps out
  of the tab order, so the reason is the visible note under it; else the note is `c:help`, else the
  option's `rdfs:comment`. `c:tooltip` is the row's tooltip.
- **Native select options** (`c:Choice`, and a segmented control's compact picker): a disabled option is
  a disabled `<option>`; its reason (else its tooltip, else its help) is the option's `title`.
- **Text**: the label in this control; a disabled option says so,
  `Backend: ( ) TCG  (•) HVF  ( ) KVM (Unavailable: KVM needs a Linux host)` (a choice's text shows
  the chosen option only).

Name the presentation (an IRI) to give its texts in several languages (`"…"@en , "…"@uk`); one named
presentation may be pointed at by several controls. A presentation is a fact like any other: remove it,
or its `c:disabled`, when the option applies, and the option can be chosen. Menus are not option
controls: a menu item is a node of its own and takes `c:disabled` itself.

### Overlays that wait for a step

An overlay (`c:Dialog`, `c:Drawer`, and the other `c:Overlay` kinds) is open while `c:open` is
true. Its own ✕ and its scrim close it through one reaction for every kind, `c:OverlayClose`, and
Escape clicks the ✕ of the last open overlay. When a step must be done before the panel goes (a
value shown once, a choice that cannot be skipped), say `c:dismissible false`: the reaction then
leaves it open, and a dialog or a drawer renders no ✕ (so Escape has nothing to press, and does not
reach what is under it) and a scrim that does not close it. Its title, description, focus and Text
rendering stay as they are. Give it an action that closes it, a button that `c:closes` it, or set
`c:open false` from the host once the step is done:

```turtle
ui:recovery a c:Dialog ; c:label "Save your recovery code" ; c:dismissible false ;
    c:content ui:code ; c:actions ( ui:saved ) .
ui:saved a c:Button ; c:label "I have saved it" ; c:closes ui:recovery .
```

`c:dismissible` is a fact like any other, so it can change while the overlay is open (true once the
step is done, say), and the ✕ comes back.

### Rendered state

A component asks for its rendered state with `rnd:observes` (for itself and everything shown in
it) or `rnd:observesSelf` (for itself alone), naming the aspects it wants:

```turtle
ex:board rnd:observes rnd:Focus , rnd:Hover .                       # cheap: follows events
ex:card  rnd:observesSelf rnd:Overlap , rnd:Visibility .             # measured each frame that moves
```

The rendered-state effect (`RenderedState`, `src/rendered.ts`; `mount` attaches it) writes one
`rnd:State` per observed component (`rnd:of` the component) to the rendered graph
(`urn:semblance:rendered`): `rnd:x` / `rnd:y` / `rnd:width` / `rnd:height` in whole document pixels,
`rnd:within` (the observed components it is inside), `rnd:rendered`, `rnd:inViewport` and
`rnd:ratio` (quarters), `rnd:focused` / `rnd:focusWithin` / `rnd:focusVisible`, `rnd:hovered`,
`rnd:pressed`, `rnd:scrollTop` / `rnd:scrollLeft` (steps of 8 px) with `rnd:atStart` / `rnd:atEnd` /
`rnd:overflows`, `rnd:open` / `rnd:topLayer` for native details, dialogs and popovers, and
`rnd:animating`. One `rnd:Viewport` node holds the viewport's size and scroll, so scrolling the page
rewrites two triples, not every box: a box's place in the viewport is `?y - ?scrollTop`. What moves
with the viewport (`position: fixed`: a docked window, a toast) is `rnd:fixed` and placed in the
viewport instead, so scrolling moves no box at all.
`rnd:overlaps` (both ways, neither inside the other) is a maintained view over the boxes of
components that ask for `rnd:Overlap`, joined on the 256 px grid cells they cover (`rnd:cell`), so
a box that moves is compared with its neighbours only (fixed boxes with fixed boxes).

An app turns that state into facts of its own with a maintained view over it, which ordinary
components then show: the Reader example (`demo/gallery/_ex-reader.ttl`) marks the section being
read in its table of contents and says how far along the reader is, from where its pane
(`pos:scroll pos:ScrollPane`, scrolling on its own) and its sections are.

It costs what changes. Nothing is measured without a scope. Focus, hover, press and animation
follow their events and have a node only while true. The measured aspects are read once per frame
in which something may have moved (a patch, a resize, a scroll, a transition's end): every read
before any write, then one tick with only the triples that changed. The state is on its own nodes
in its own graph, not on the components, so measuring re-runs no rule and patches nothing; and it
is never recorded in the change log. A rule that wants it reads it (`sem:follows`, a query), and
should not move what it measures. A CSS animation is measured where it starts and ends, not
during it. Tests pass a layout of their own (`RenderedOptions.layout`, as `test/rendered-layout.ts`
does), since linkedom has none.

### When the page is busy

A *turn* is everything one input causes: an event's reactions, the tick's maintained views and
every projection's rule evaluations. `runtime.watchdog` gives a turn a budget (off by default; the
stall effect sets it from the app's `sem:budget`, 1.5 s). The engine asks it between evaluations
(a counter; the clock is read every 8 evaluations and at every rule batch); over budget, the turn
is **suspended** at a consistent point: strata below the one it reached are complete, every derived
triple comes from a complete evaluation, and the pending (rule, focus) pairs are **held**. The page
renders and answers again. Reactions and maintained views compute one consistent change each, so
they are timed and blamed, not cut: a turn they took over budget suspends at the engine's first
check.

```turtle
ui:watchdog a sem:Watchdog ; sem:budget "PT1.5S"^^xsd:duration ; sem:stallDialog ui:busy .
ui:busy a c:Dialog ; c:label "The page is busy" ; c:content ui:busyReport ; c:actions ( ui:stop ui:continue ) .
ui:busyReport a c:StallReport ; c:of ui:watchdog .
ui:continue a c:Button ; c:label "Continue" ; sem:decides ui:watchdog ; sem:stallChoice sem:Continue .
ui:stop a c:Button ; c:label "Stop" ; sem:decides ui:watchdog ; sem:stallChoice sem:Stop .
```

```ts
const stalls = new StallMonitor(runtime, { watchdog: UI + 'watchdog', bus, flush })
stalls.attach()   // suspended turns: a sem:Stall record, sem:Stalled, the dialog, the decision
stalls.observe()  // hangs nothing could interrupt: a heartbeat worker and long-task observers
```

`StallMonitor` (`src/behaviour/stall.ts`) records a `sem:Stall` in the performance graph (what was
slowest, for which focus, how much is done and waiting, the event that started the turn) and raises
`sem:Stalled` on the watchdog; `sem:OpenStallDialog` opens the dialog. The buttons' reaction
(`sem:DecideStall`) writes `sem:decision`, and the effect does it:

- **Continue** (`runtime.continueStall(sliceMs)`): the held work runs in slices with a yield
  between them; the report shows progress. Continued to the end, the result is the same as a turn
  that was never suspended. Closing the dialog without deciding continues too.
- **Stop** (`runtime.stopStall()`): the held work is dropped. Pairs whose focus is gone are
  retracted (no query); the others keep the output of their last complete evaluation and are
  counted out of date (`sem:outOfDate`, `runtime.stopped`) until their input changes again (they
  are then evaluated as usual) or `sem:Retry` (`runtime.retryStopped()`) runs them. Nothing is
  rolled back: the input change, the views and the change log stay as the stalled turn left them.
- **One long query** cannot be interrupted from outside. A store with `setDeadline` (Semblance's
  WASM engines) stops a query at the end of the budget with `QueryInterrupted`; the pair stays
  held, and runs without a deadline when continued. Oxigraph has no such hook.
- **Hangs nothing could interrupt** (a long query on Oxigraph, DOM patching, layout) are noticed
  once the page answers again, by a heartbeat in a Web Worker (it also hears, from inside long
  turns, which rule and focus the engine is on) and by `long-animation-frame` / `longtask`
  observers. Each is blamed on the turn, or the DOM patch, it overlapped, logged to `sem:StallLog`
  (a bounded LDES in the performance graph), and announced (`sem:Unresponsive`) when it lasted
  longer than `sem:hangAfter`. The site lists them in Tools › Engine.
- **Sandboxes** (`Sandboxes`, `buildSandbox`) have a budget of their own (`budgetMs`): a sandbox
  over it stops itself and shows the problem inline.

## Where things are

| | |
|---|---|
| `ontology/core.ttl` | rules, renderings, strata, layers |
| `ontology/components/<group>.ttl` | component vocabularies, renderings and reactions |
| `ontology/components/groups.ttl` | the component groups, and each class's group (`sem:group`; parts with their component) |
| `ontology/shapes/components.ttl` | component shapes |
| `ontology/theme/*.ttl` | tokens, styles, themes |
| `ontology/layers/*.ttl` | the layers (`foreign.ttl`: islands for foreign components, mounted by `src/foreign.ts`) |
| `src/components/<group>.ts` | function twins and reaction functions |
| `demo/gallery/<group>.ttl` | the Components page's specimens; each says which classes it demonstrates (`c:demonstrates`) and sits on their group's page (`test/gallery.test.ts`) |

# Using Semblance

For whoever builds an app with Semblance, a person or an agent. In the installed package this is
`guide/README.md`, for the version you have; on the web, for the latest,
<https://semblance.dev/llms/guide/README.md>. Beside it, `components/<name>.md` has each component below
with its properties and a complete example (`c:DataGrid` is `components/data-grid.md`),
`components/README.md` lists them all, and `examples/` has whole apps. Read this page, then the pages of
the components you pick. You should not need to read `lib/`.

## Four rules

1. **Look for the component first.** Semblance has over a hundred, and they carry the keyboard,
   accessibility, languages, themes and phone widths with them. Go through what the page must do and
   find each thing in [the table](#what-you-need-and-what-it-is). A page of `c:Stack`, `c:Text`,
   `c:Card` and `c:Button` alone is nearly always a page that missed its table, filter, timeline,
   stepper or description list.
2. **Do not restyle them.** No CSS file, no `sty:StyleRule` on a `c:` class, no selector that reaches
   into one (`[data-sem-c=…]`, `.sem-…`). The theme styles every component, in ten themes, light and
   dark. What you would change has a property: spacing and layout in `pos:`, colour and weight in
   `sty:` ([the table](#instead-of-css)). A brand is a theme, not overrides. A subclass of a component is
   still that component. `npx semblance check` reports all of it as an error and **the build fails on it**.
3. **The page is in the graph, not in host code.** Components are data, in Turtle. `main.ts` mounts them
   and talks to the network; it does not build elements, add listeners or hold state. Controls write
   properties of nodes, what depends on them reads those, and a reaction (`beh:Reaction`) says what a
   click means. An `ext:Island` or a `c:HostSlot` is for something that exists already (an editor, a
   map), never for the page or a part of it: inside one there is no component, theme or language.

4. **No HTML of your own.** Not a `<div>` in `innerHTML`, `createElement`, JSX or `index.html`; not a rule
   that makes `rdfhtml:` elements; not markup in a label. It has none of what rule 1 lists. `npx semblance
   check` reports it as an error and **the build fails on it**; in development the page
   itself says so, in a banner. What to do instead is [below](#when-you-are-about-to-write-html).

**How to work.** Write down each thing the page must do. Beside each, the component that does it.
Start from [the page below](#a-page-to-start-from) and open the pages of the components you picked. Build, then run `npx semblance check`: it
reports terms that do not exist (a misspelled property is silently ignored otherwise), shapes not met,
HTML of your own, and styles over the components. Fix what it says, and look at the page.

## What you need, and what it is

**The frame of an app**

| need | component |
|---|---|
| a top bar: name, logo, navigation, actions | `c:AppBar` |
| which area, page or section, each with its own content | `c:Switch` shows the case of a property; `c:NavList` (vertical), `c:Segmented` (a few, in a bar) or `c:Tabs` chooses it |
| where one is in a hierarchy, and back up | `c:Breadcrumbs` |
| a table of contents, folders, any hierarchy to browse | `c:Tree` |
| steps to go through | `c:Stepper` with a `c:Switch` |
| jump to anything or run any command by typing (⌘K) | `c:CommandPalette` |
| pages of a long list | `c:Pagination` |
| arranging parts | `c:Stack` (with `pos:`), `c:Grid` (equal tiles that wrap), `c:SplitView` (two panes, resizable), `c:Divider`, `c:Spacer`, `c:Surface` |
| a titled group | `c:Card`; a whole card that is a link: `c:LinkedCard` |
| a row of controls over something | `c:Toolbar` |
| status along the bottom | `c:StatusBar` |
| a panel docked to an edge; panes one rearranges | `c:DockPanel`; `c:TiledWorkspace` |
| light or dark | `c:ThemeSwitcher` |
| movable windows | `c:Desktop` with `c:Window`, `c:Palette`, `c:Taskbar` |

**Showing data**

| need | component |
|---|---|
| records to scan, sort, filter, select, hide columns of; hundreds of them | `c:DataGrid`, with `c:TextFilter`, `c:ValueFilter`, `c:FlagFilter` |
| the rows of a query, sortable | `c:Table` |
| one record: names and values | `c:DescriptionList`; a compact row of them: `c:Metrics` |
| a short list of items, with check boxes | `c:List` |
| a key figure, with its change | `c:Stat`, in a `c:Grid`; a trend in it: `c:Sparkline` |
| so much of a limit (storage, quota, progress) | `c:Progress` |
| over time, compared, distributed | `c:LineChart`, `c:AreaChart`, `c:ColumnChart`, `c:BarChart`, `c:PieChart`, `c:DonutChart`, `c:ScatterChart`, `c:Histogram`, `c:BoxPlot`, `c:Heatmap`; a limit on one: `c:Threshold`; a key to the colours of several: `c:Legend` |
| what happened, in order | `c:Timeline` |
| when things ran, relative to one another | `c:GanttChart`; a week of appointments: `c:Calendar` |
| cards that move through stages | `c:Board` |
| messages between people | `c:MessageList` |
| boxes and arrows: what uses what | `c:Canvas` with `c:Connector`; explained step by step: `c:Walkthrough` with `c:Mention` |
| an editable spreadsheet | `c:Sheet` |
| a person | `c:Avatar`, `c:AvatarGroup` |
| an amount of money | `c:Money` |
| pictures | `c:Gallery` and `c:Lightbox`; one: `c:ImageView` |
| code, a command, a log | `c:Code` with `c:block true`; a key: `c:Kbd`; all the app's shortcuts: `c:ShortcutList` |
| JSON; a payload of any type | `c:JsonTree`; `c:BodyViewer` |
| what changed between two texts | `c:DiffView` |
| how many are in a collection | `c:CountBadge` |

**Showing RDF, and Semblance itself**

| need | component |
|---|---|
| write and run SPARQL; the results of a query | `c:QueryWorkbench`; `c:ResultTable`, `c:ResultGraph`, `c:ResultTurtle` |
| a resource to read or edit as a tree; its triples | `c:RdfEditor`; `c:TriplesView` |
| what an ontology says of a term; its terms to browse | `c:TermOverview`, `c:ClassDoc`; `c:TermTree` |
| the newest members of an event stream, as RDF | `c:StreamMembers` |
| points under points | `c:Outline` |
| bytes; the fields of a binary format | `c:HexView`; `c:ByteLayout` |
| an example that runs and can be edited | `c:LiveExample` |
| what the page remembers, and forgetting it | `c:PolicyList` |

**Asking for something**

| need | component |
|---|---|
| a line of text; several | `c:TextField`; `c:TextArea` |
| search | `c:SearchField` |
| one of two to five, all visible | `c:Segmented` (a mode), `c:RadioGroup` (an answer, with help for each) |
| one of more | `c:Choice`; of many, found by typing: `c:Combobox` |
| several of a few; several of many, or new ones | `c:Chips`; `c:TagInput` |
| yes or no | `c:ToggleSwitch` (takes effect now), `c:Checkbox` (part of a form), `c:Toggle` (a button that stays pressed) |
| a number in a range | `c:Slider` |
| a date; a period; a time; a month shown | `c:DateField`; `c:DateRangeField`; `c:TimeField`; `c:MonthGrid` |
| a one-time code | `c:CodeInput` |
| files, with each one's progress | `c:FileDrop` |
| a label, help and an error for any other control | `c:Field` |
| a whole form from a SHACL shape | `c:ShapeForm` |
| code to edit; a document to write | `c:CodeEditor`; `c:BlockEditor` |

**Acting and answering**

| need | component |
|---|---|
| do it | `c:Button` (one `sty:intent sty:Primary` per view); a glyph alone: `c:IconButton`; two or three that belong together: `c:ButtonGroup` |
| several things one can do with a row or a card | `c:Menu` of `c:MenuItem` |
| ask before something that cannot be undone; a short task | `c:Dialog` |
| details or filters beside the page | `c:Drawer`; a small panel at a button: `c:Popover` |
| copy a link, a command, a text | a `c:IconButton` that is also a `clip:Copier` ([how](#how-they-are-wired)) |
| say that it is done | `c:ToastRegion`, from reactions that `ann:announces`; a `c:Toast` |
| something that must not be missed | `c:Alert` |
| a state, a category, a version | `c:Badge`; one that can be removed or chosen: `c:Tag` |
| nothing here, and what to do about it | `c:EmptyState` (a list, table or grid has `c:emptyText`) |
| waiting; whether something is live | `c:Skeleton`, `c:Spinner`; `c:LiveIndicator` |
| sections that open when needed (questions, advanced settings) | `c:Accordion` of `c:AccordionItem` |
| text and its parts | `c:Heading`, `c:Text` (inline links, keys and code as its `c:children`), `c:Link`, `c:Blockquote` |

Your own React or web component (an editor, a map) goes in an `ext:Island`, not in a hole in the page:
<https://github.com/inferal-oss/semblance/blob/main/docs/FOREIGN.md>.

## A page to start from

A bar, then a column as wide as a page reads well; figures in a grid; what one works with beside what is
chosen in it. It is complete, needs no CSS, and stacks on a phone. Keep its frame and change what is in it.

```turtle
@prefix ex: <https://example.org/app#> .
ex:prefixes sh:declare [ sh:prefix "ex" ; sh:namespace "https://example.org/app#"^^xsd:anyURI ] .

ex:page a c:Stack ; sty:colorScheme sty:System ; c:children ( ex:bar ex:main ) .
ex:bar a c:AppBar ; c:label "Depot" ; c:actions ( ex:nav ) ; c:moreActions ( ex:scheme ) .
ex:nav a c:Segmented ; c:label "Area" ; c:controls ex:app ; c:property ex:area ; c:compactAs c:Picker .
ex:scheme a c:ThemeSwitcher ; c:label "Light or dark" ; c:controls ex:page ; c:property sty:colorScheme .
ex:app ex:area ex:Today .
ex:area a owl:ObjectProperty ; rdfs:range ex:Area .
ex:Today a ex:Area ; rdfs:label "Today" ; sem:order 1 .
ex:Drivers a ex:Area ; rdfs:label "Drivers" ; sem:order 2 .

ex:main a c:Switch ; c:controls ex:app ; c:property ex:area ; c:cases ( ex:in-today ex:in-drivers ) .
ex:in-today c:when ex:Today ; c:content ex:today .
ex:in-drivers c:when ex:Drivers ; c:content ex:drivers .

# Every area is a column with the same width, inset and gap.
ex:today a c:Stack ; pos:measure pos:PageMeasure ; pos:inset tok:space-5 ; pos:gap tok:space-5 ;
    c:children ( ex:title ex:figures ex:work ) .
ex:title a c:Heading ; c:level 1 ; c:label "Today" .
ex:drivers a c:Stack ; pos:measure pos:PageMeasure ; pos:inset tok:space-5 ; pos:gap tok:space-5 ; c:children ( ex:no-drivers ) .
ex:no-drivers a c:EmptyState ; c:label "No drivers yet" .

ex:figures a c:Grid ; c:minWidth "180px" ; c:columns 3 ; pos:gap tok:space-4 ; c:children ( ex:sent ex:late ex:load ) .
ex:sent a c:Stat ; c:label "Delivered" ; c:value 128 ; c:delta 12 .
ex:late a c:Stat ; c:label "Late" ; c:value 6 ; c:delta -2 ; c:lowerIsBetter true .
ex:load a c:Stat ; c:label "Van load" ; c:value 74 ; c:unit "%" .

ex:work a c:Stack ; pos:layout pos:Sidebar ; pos:gap tok:space-4 ; c:children ( ex:list ex:chosen ) .
ex:list a c:Card ; c:label "Deliveries" ; c:content ex:list-body .
ex:list-body a c:Stack ; pos:gap tok:space-3 ; c:children ( ex:search ex:grid ) .
ex:search a c:SearchField ; c:label "Find a delivery" ; c:controls ex:find ; c:property c:filterText .
ex:find a c:TextFilter ; c:searches ex:what , ex:to .
ex:grid a c:DataGrid ; c:label "Deliveries" ; c:collection ex:deliveries ; c:gridColumns ( ex:col-what ex:col-to ex:col-state ) ;
    c:filteredBy ex:find ; c:selectedRow ex:d1 ; c:emptyText "Nothing matches. Clear the search to see them all." .
ex:col-what a c:GridColumn ; c:label "What" ; c:cellProperty ex:what .
ex:col-to a c:GridColumn ; c:label "To" ; c:cellProperty ex:to .
ex:col-state a c:GridColumn ; c:label "State" ; c:cellProperty ex:state ; c:cellAs c:BadgeCell .
ex:chosen a c:Card ; c:label "Chosen" ; c:content ex:details .
ex:details a c:DescriptionList ; c:bindFrom ex:grid ; c:bindProperty c:selectedRow ; c:fields ( ex:what ex:to ex:state ) ;
    c:emptyText "Choose a delivery." .

ex:deliveries a ldes:EventStream ; ldes:sequencePath ex:number ; tree:member ex:d1 , ex:d2 .
ex:d1 ex:number 1 ; ex:what "Two desks" ; ex:to "Harbour Street 4" ; ex:state ex:Done .
ex:d2 ex:number 2 ; ex:what "A piano" ; ex:to "Mill Lane 19" ; ex:state ex:Delayed .
ex:what rdfs:label "What" . ex:to rdfs:label "To" . ex:state rdfs:label "State" .
ex:Done rdfs:label "Delivered" ; sty:tone sty:Success .
ex:Delayed rdfs:label "Late" ; sty:tone sty:Danger .
```

**What makes a page look composed:**

- Every column, row and grid with more than one child says `pos:gap`: `tok:space-5` between the parts of a
  page, `tok:space-4` between cards and figures, `tok:space-2` or `tok:space-3` between controls.
- One frame around a thing. A `c:Stat`, `c:DataGrid` or `c:Surface` has its own: figures go straight into
  a `c:Grid`, not into cards; a card does not go into a card.
- A `c:Grid` says `c:columns`, as many as there are tiles (up to four or so), and they fill the row; with
  `c:minWidth` alone a few tiles stand at its start. They go below one another where it is narrow.
- One `c:level 1` heading for a page. A card's `c:label` is its heading; a section inside it is level 3.
- `pos:Sidebar` makes two columns of one width; beside a wide list, `pos:AsideEnd` a narrow one after it.
  Names and values (`c:DescriptionList`) need the wider kind.
- Text people read: "09:29", "in 3 days", "Two desks", not a whole `xsd:dateTime` or an identifier.
- `<style>body { margin: 0 }</style>` in `index.html`, so that the bar reaches the edges.

## How they are wired

**A control edits a property of a node**: `c:controls` the node, `c:property` the property. Its
options are the instances of the property's `rdfs:range`, in `sem:order`, by their `rdfs:label`
(or a list, `c:options`). Two controls of one property agree without more.

```turtle
ex:filters ex:state ex:Any .
ex:state a owl:ObjectProperty ; rdfs:label "State" ; rdfs:range ex:State .
ex:Any a ex:State ; rdfs:label "All" ; sem:order 1 .
ex:Running a ex:State ; rdfs:label "Running" ; sem:order 2 .
ex:by-state a c:Segmented ; c:label "State" ; c:controls ex:filters ; c:property ex:state .
```

Areas of an app are the same thing, with a `c:Switch` that shows the case of the value:

```turtle
ex:areas a c:Switch ; c:controls ex:app ; c:property ex:area ; c:cases ( ex:in-jobs ex:in-settings ) .
ex:in-jobs c:when ex:Jobs ; c:content ex:jobs-page .
ex:in-settings c:when ex:Settings ; c:content ex:settings-page .
```

**Records** are members of a collection. A grid takes them as they are in your data, but each needs a
number that orders it, named by the collection's `ldes:sequencePath` (or the grid's `c:sequenceProperty`):
**a member without one is not a row**, so a grid that shows nothing usually lacks it. A column names the
property it shows; a filter is a node that controls edit:

```turtle
ex:jobs a ldes:EventStream ; ldes:sequencePath ex:number ; tree:member ex:job1 , ex:job2 .
ex:job1 ex:number 1 . ex:job2 ex:number 2 .
ex:grid a c:DataGrid ; c:label "Jobs" ; c:collection ex:jobs ; c:gridColumns ( ex:col-name ex:col-state ) ;
    c:filteredBy ex:find ; c:emptyText "No job matches. Clear the search to see them all." .
ex:col-name a c:GridColumn ; c:label "Name" ; c:cellProperty rdfs:label .
ex:col-state a c:GridColumn ; c:label "State" ; c:cellProperty ex:state ; c:cellAs c:BadgeCell .
ex:find a c:TextFilter ; c:searches rdfs:label .
ex:search a c:SearchField ; c:label "Find a job" ; c:controls ex:find ; c:property c:filterText .
```

The chosen row is `c:selectedRow` of the grid. What shows it beside the list binds to that, with no
reaction: `ex:details a c:DescriptionList ; c:bindFrom ex:grid ; c:bindProperty c:selectedRow ; c:fields ( … )`.

**Charts and tables** draw the rows of a `sem:View`, a SPARQL `SELECT` over your data (a table's
`c:query`, a chart's `c:view`). A chart's view is also maintained, `iv:View ; iv:materialize iv:Graph`:
without it the chart is a line of text saying so. Keep what goes along the axis short ("09:05", "Mon"),
a whole date and time does not fit:

```turtle
ex:per-day a sem:View , iv:View ; iv:materialize iv:Graph ; sem:select """SELECT ?day ?n WHERE { ?d a ex:Day ; ex:date ?day ; ex:count ?n } ORDER BY ?day""" .
ex:visits a c:ColumnChart ; c:label "Visits per day" ; c:view ex:per-day ; c:categoryVariable "day" ; c:valueVariable "n" .
```

Declare your own prefixes once for every query (`ex:prefixes sh:declare [ sh:prefix "ex" ; sh:namespace
"https://example.org/app#"^^xsd:anyURI ]`). Name in `c:dataset` the nodes a query's answer depends on (the
filters), so the chart or table follows them.

**A dialog, drawer or palette** is opened by a button that `c:opens` it and closed by one that
`c:closes` it. Put it among the page's children.

```turtle
ex:stop a c:Button ; c:label "Stop the job" ; sty:tone sty:Danger ; c:opens ex:confirm .
ex:confirm a c:Dialog ; c:label "Stop this job?" ; c:help "Its output so far is kept." ; c:actions ( ex:keep ex:do-stop ) .
ex:keep a c:Button ; c:label "Keep it running" ; c:closes ex:confirm .
ex:do-stop a c:Button ; c:label "Stop it" ; sty:intent sty:Danger ; c:closes ex:confirm .
```

**What a click means** is a reaction: what to delete and what to insert, as `CONSTRUCT`s. It says so
in a toast with `ann:announces`:

```turtle
ex:Stop a beh:Reaction ; beh:when beh:Click ; beh:source ex:do-stop ;
    beh:deletes """CONSTRUCT { ?job ex:state ?s } WHERE { ex:grid c:selectedRow ?job . ?job ex:state ?s }""" ;
    beh:inserts """CONSTRUCT { ?job ex:state ex:Stopped } WHERE { ex:grid c:selectedRow ?job }""" ;
    ann:announces "Job stopped" ; ann:tone sty:Success .
ex:toasts a c:ToastRegion ; ann:from beh:ChangeLog .
```

**Copying** is a mixin: a button that is a `clip:Copier` copies the value of a property of a node, shows
that it did and says so in a toast.

```turtle
ex:copy a c:IconButton , clip:Copier ; c:label "Copy the link" ; clip:copies ex:link1 ; clip:property ex:url .
```

**A timeline** shows a stream of events, newest first. The page's own is `beh:ChangeLog`. For your data's
history, say each event with its class (whose `rdfs:label` is what happened), its time, its subject and
its place in the order:

```turtle
ex:history a ldes:EventStream ; tree:member ex:e1 , ex:e2 ; beh:latest ex:e2 .
ex:e1 a ex:Opened ; beh:sequence 1 ; beh:at "2026-03-02T09:12:00Z"^^xsd:dateTime ; beh:target ex:link1 .
ex:e2 a ex:Renewed ; beh:sequence 2 ; beh:at "2026-03-04T16:40:00Z"^^xsd:dateTime ; beh:target ex:link1 ; beh:previous ex:e1 .
ex:Opened rdfs:label "Opened" . ex:Renewed rdfs:label "Renewed" .
ex:what-happened a c:Timeline ; c:label "What happened" ; c:of ex:history ; c:limit 10 .
```

**A form is checked by SHACL.** `val:validates` a property shape on the field shows its message there;
`val:requires` on the button keeps it disabled until the fields conform.

```turtle
ex:email a c:TextField ; c:label "Email" ; val:validates ex:EmailShape .
ex:next a c:Button ; c:label "Continue" ; sty:intent sty:Primary ; val:requires ( ex:email ) .
ex:EmailShape a sh:PropertyShape ; sh:path c:value ; sh:minCount 1 ; sh:pattern "^[^@ ]+@[^@ ]+$" ; sh:message "Enter an email address." .
```

## Instead of CSS

| you would write | say |
|---|---|
| `display: flex; flex-direction` | a `c:Stack` is a column; `pos:direction pos:Row` makes it a row, which wraps |
| `gap`, `padding` | `pos:gap`, `pos:inset` with `tok:space-1` … `tok:space-8` |
| `align-items`, `justify-content` | `pos:align pos:Start`, `pos:Center`, `pos:End`, `pos:Baseline`; `pos:justify pos:SpaceBetween`, `pos:PackEnd` |
| `max-width; margin: auto` | `pos:measure pos:PageMeasure`, `pos:WideMeasure` (dashboards), `pos:ReadingMeasure` (prose) |
| `grid-template-columns` | `c:Grid` with `c:minWidth`, `c:columns`; `pos:layout pos:Aside` (navigation beside the page), `pos:Sidebar` (two columns of one width), `pos:AsideEnd` (a narrow column after the page), `pos:Columns`; cards whose headers and bodies line up: `pos:AlignedColumns`; fields on a line: `pos:FieldRow` |
| `overflow: auto; max-height` | `pos:scroll pos:ScrollPane` |
| `position: sticky` | `pos:sticky pos:StickToTop` |
| `text-align` | `pos:textAlign pos:TextEnd`; a column of numbers: `c:align` on the column |
| `color`, `background` for a meaning | `sty:tone sty:Info`, `sty:Success`, `sty:Warning`, `sty:Danger`, `sty:Accent`, `sty:Neutral` |
| how loud a button or badge is | `sty:intent sty:Primary`; `sty:emphasis sty:Solid`, `sty:Soft`, `sty:Outline`, `sty:Ghost` |
| `font-size`, `font-weight` | `sty:textStyle sty:Display`, `sty:Title`, `sty:Subtitle`, `sty:Body`, `sty:Caption`, `sty:Overline`, `sty:Mono`; `c:level` of a heading |
| a smaller control; a denser page | `sty:size sty:Small`; `sty:density sty:Compact` |
| `box-shadow` | `sty:elevation sty:Raised` on a `c:Surface` |
| `@media (max-width)` | nothing: rows wrap, grids reflow, asides stack; `c:compactAs c:Picker` for a long `c:Segmented` |
| dark mode | nothing: every theme has it; `sty:colorScheme` on the page |
| brand colours and fonts | a theme: `sty:theme` on the page with one of the ten, or [your own](#a-brand) that gives the tokens values |
| a strip of small marks in one row, `flex: 1` on each | a `c:Grid` with `c:columns` and `c:minWidth` (below) |
| bold or italic words | what they stand for: a `c:Badge`, a `c:Heading`, `sty:tone`, `sty:textStyle sty:Subtitle` |

A strip of days, steps or seats is a grid of small buttons. It fills its row, and on a phone it wraps into
even rows. Give each mark a tone and a label, which is its tooltip too:

```turtle
ex:days a c:Grid ; c:columns 30 ; c:minWidth "26px" ; pos:gap tok:space-1 ; c:children ( ex:day1 ex:day2 ) .
ex:day1 a c:IconButton ; c:icon "1" ; c:label "1 December: no problems" ; sty:tone sty:Success ; sty:emphasis sty:Solid ; sty:size sty:Small .
ex:day2 a c:IconButton ; c:icon "2" ; c:label "2 December: down for an hour" ; sty:tone sty:Danger ; sty:emphasis sty:Solid ; sty:size sty:Small .
```

### A brand

A theme gives tokens, colours and fonts their values, each for light and dark. It says no layout: no
`padding`, `width` or `border-radius`; those are tokens or properties of the components.

```turtle
ex:page a c:Stack ; sty:theme ex:Brand .
ex:Brand a sty:Theme ; sem:slug "ex-brand" ; rdfs:label "Brand" ; sty:declares
    [ sty:property "--sem-accent" ; sty:raw "light-dark(#0b6e4f, #5fd3a8)" ] ,
    [ sty:property "--sem-canvas" ; sty:raw "light-dark(#f6f3ec, #10201a)" ] ,
    [ sty:property "font-family" ; sty:raw "Georgia, serif" ] .
```

CSS is left for what is not a component: `html` and `body` (a `margin`, a background), the element Semblance
is mounted in, `@font-face`, and the stylesheet an `ext:Island`'s adapter imports for what is in it.

If it still looks wrong, the likely cause is the wrong component or a missing container, not missing
CSS: a page without `pos:measure` and `pos:inset` runs edge to edge, a column without `pos:gap` sticks
together, a list of `c:Text` wants to be a table.

## When you are about to write HTML

| you would write | say |
|---|---|
| a `<div>` around things | a `c:Stack`, `c:Grid`, `c:Card` or `c:Surface` with `pos:gap`, `pos:inset` |
| a heading, a line with a link or a key in it | `c:Heading`; a `c:Text` whose `c:children` are `c:Link`, `c:Kbd`, `c:Code` |
| a `<ul>` from a loop | `c:List`, `c:DataGrid` or `c:Timeline` over the records |
| a text put together from data | a class of yours that is `rdfs:subClassOf c:Text`, and a rule that derives its `c:label` (below) |
| a row of marks (uptime, steps, a rating) | a chart (`c:Heatmap`, `c:ColumnChart`, `c:Sparkline`), `c:Progress`, `c:Stepper`, or `c:Badge`s in a `c:Stack` |
| HTML someone gave you | its content as components: a heading, texts, links |

A rule can write what a component says without writing an element. The component still renders it:

```turtle
ex:Summary rdfs:subClassOf c:Text .
ex:summary a ex:Summary .
ex:Summarize a sem:Rendering ; sem:targets ex:Summary ; sem:stratum -15 ; sem:inputOnly true ; sem:watchesAnywhere ex:state .
ex:Summarize-sparql a sem:Rule ; sem:implements ex:Summarize ; sem:construct """
CONSTRUCT { $this c:label ?line } WHERE {
  { SELECT (COUNT(?d) AS ?late) WHERE { ?d ex:state ex:Delayed } } BIND(CONCAT(STR(?late), " late") AS ?line)
}""" .
```

## A component of your own

When nothing above does it, after looking: your domain's own figure, not a table, a badge or a button.
First try to compose: a component's content is any component (`c:content`, `c:children`), and an
instance of a class of yours that is `rdfs:subClassOf c:Card` is still a card. When you do write one,
its rule renders your part of it and its style rules apply to your class only, with tokens
(`sty:token tok:…`), not raw values:
<https://github.com/inferal-oss/semblance/blob/main/docs/COMPONENTS.md>.

That rule is HTML of your own, so the build refuses it without a reason in the graph. Name the components
you looked at and what they lack:

```turtle
[] a um:Exception ; um:component ex:SeatMap ; um:because "Seats at their places in the room: c:Grid and c:Heatmap have rows only." .
```

It is not a way past the check. Add one only when you were asked for a component of your own; every report
lists it for whoever reviews the work. "Simpler", "faster" or "custom look" is not a reason. HTML from host
code has no such exception: it is only in the adapter of an `ext:Island`, for something that exists already.

## A site of many pages

`npx semblance build` renders every address beforehand, and each page can name the graphs its client
needs first (`pageGraphs` in `semblance.config.ts`), so it is interactive sooner. The rest then come in
when a page needs them, on the click that shows it, which makes that click slow. Say on your memory
budget how far ahead of need they come, and choose this by default:

```turtle
ex:memory a ret:MemoryBudget ; ret:loadAhead ret:Near .   # ret:Eager where memory allows
```

`ret:Near` takes in the graphs of the pages next to the current one before they are prepared;
`ret:Eager` takes in every graph once the first page is quiet, for more memory. Without it,
`ret:WhenNeeded`. A host that loads graphs as pages need them wires it (docs/SSR.md, "Bytes";
semblance.dev's `demo/main.ts`).

A long part below what a page is for (a walkthrough, a source listing, comments under an article)
need not hold up the click that shows the page: `sem:afterPaint true` on it, and it is evaluated
once the page has painted without it. The host asks for it (`runtime.paintFirst = true`, then
`runtime.painted()` after each patch and `runtime.afterPaint()` after the paint, as `demo/main.ts`
does); a server renders it with the rest.

## Whole apps to start from

In `examples/`: each a complete page in one file, with comments. Take the one nearest to yours.

| page | file |
|---|---|
| figures, charts and a table that follow filters | `dashboard.ttl`, `warehouse.ttl`, `budget.ttl` |
| a list with a viewer, files dropped in | `files.ttl` |
| several steps, with validation and a summary | `checkout.ttl` |
| settings: a draft, save, discard | `settings.ttl` |
| signing in, with a code | `signin.ttl` |
| messages, people, threads | `chat.ttl` |
| stages; a week | `kanban.ttl`; `calendar.ttl` |
| a document to read, with its contents | `reader.ttl` |
| what happened, live | `activity.ttl` |
| pictures | `photos.ttl` |
| a list of things to do, on the screen and as text | `todo.ttl` |
| a page in several languages | `localized.ttl` |
| a form made from a SHACL shape; a dataset edited as structure | `shapes.ttl`; `rdf.ttl` |
| a spreadsheet with formulas | `sheet.ttl` |
| an outline several people write at once | `collab.ttl` |
| a block editor with a block type of your own | `blocks.ttl` |
| a log that grows past what memory holds | `archive.ttl` |

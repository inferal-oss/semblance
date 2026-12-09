import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Parser, Store } from 'n3'
import { describe, expect, it } from 'vitest'
import { NS } from '../src/ns.ts'
import { ONTOLOGY_FILES } from '../src/ontology.ts'

// Every component a person can declare (a subclass of sem:Component with a sem:slug) says what a
// well-formed instance looks like: a SHACL node shape targets it or a superclass of it (the component
// shapes layer, ontology/layers/shapes.ttl). sem:ComponentShape, which every component meets, does not
// count. A class that needs none is listed here, with the reason.

/** Components that need no shape of their own, by why. */
const NO_SHAPE: Record<string, Record<string, string>> = {
  // Minted by their component's rule from what it shows, never declared: the rule is what makes them well formed.
  'parts minted by rules': {
    'c:AreaPoint': 'a point of an area chart (c:SeriesPlan)',
    'c:BarCategory': 'a bar of a bar chart (c:SeriesPlan)',
    'c:BarPoint': 'a segment of a bar chart (c:SeriesPlan)',
    'c:BoxPoint': 'a box of a box plot (c:SeriesPlan)',
    'c:ColumnPoint': 'a column of a column chart or histogram (c:SeriesPlan, c:HistogramPlan)',
    'c:HeatCell': 'a cell of a heatmap (c:SeriesPlan)',
    'c:LinePoint': 'a point of a line chart (c:SeriesPlan)',
    'c:ScatterPoint': 'a point of a scatter chart (c:SeriesPlan)',
    'c:SlicePoint': 'a slice of a pie or donut (c:SeriesPlan)',
    'c:ChartSeries': 'a legend item of a series chart (c:SeriesPlan)',
    'c:GanttTask': 'a task of a Gantt chart (c:GanttPlan)',
    'c:BoardCard': 'a card of a c:Board, per item',
    'c:ByteCell': 'a field of a c:ByteLayout',
    'c:CalendarEntry': 'an item as a c:Calendar shows it',
    'c:CanvasItem': 'the box a c:Canvas drags each of its components in',
    'c:ChangeEntry': 'a change a c:ChangeLog shows when one is selected',
    'c:ChangeSummary': 'a change card of a c:ChangeLog',
    'c:MigrationView': 'a migration of a c:ChangeEntry',
    'c:GridRow': 'a row of a c:DataGrid, minted by its window',
    'c:JsonNode': 'a value of a c:JsonTree, minted by its parsing',
    'c:ListItem': 'an item of a c:List',
    'c:Message': 'a message of a c:MessageList',
    'c:OutlineItem': 'a point of a c:Outline',
    'c:RdfProperty': 'a predicate row of a c:RdfEditor',
    'c:RdfTerm': 'a term row of a c:RdfEditor',
    'c:SourceBack': 'the back of a c:Flippable',
    'c:TimelineItem': 'an event of a c:Timeline',
    'c:TreeItem': 'a node of a c:Tree',
    'c:TypeaheadOption': 'an option of a typeahead (c:TypeaheadOptions)',
    'blk:BlockHandle': 'the drag handle before a block of a c:BlockEditor',
    'blk:Typeset': "a formula block's typeset TeX in a c:BlockEditor",
  },
  // A base to subclass: what an instance needs is said on its subclass.
  abstract: {
    'ext:Island': 'a subclass says ext:adapter, ext:tag or ext:widget, and its inputs and outputs',
  },
  // Every property it reads is already constrained by sem:ComponentShape (c:label, sty:, pos:) or it reads none.
  'nothing to constrain beyond sem:ComponentShape': {
    'c:Divider': 'c:label and pos:direction',
    'c:GraphMark': 'its label and sty:size; its geometry is data on the class',
    'c:PolicyList': 'lists every per:Policy; reads nothing of its own',
    'c:ShapeReport': 'lists every SHACL result; c:label and c:emptyText',
    'c:ShortcutList': 'lists every key:shortcut; reads nothing of its own',
    'c:Spacer': 'empty space; reads nothing',
    'c:Spinner': 'c:label, sty:size and sty:tone',
  },
}

const RDFS = NS.rdfs
const expand = (name: string) => {
  const [prefix, local] = name.split(':')
  return (NS as Record<string, string>)[prefix] + local
}

describe('component shapes', () => {
  const store = new Store()
  for (const f of ONTOLOGY_FILES) store.addQuads(new Parser().parse(readFileSync(join('ontology', f), 'utf8')))
  const supers = (c: string) => {
    const seen = new Set<string>()
    const todo = [c]
    while (todo.length) {
      const x = todo.pop()!
      if (seen.has(x)) continue
      seen.add(x)
      for (const q of store.getQuads(x, RDFS + 'subClassOf', null, null)) todo.push(q.object.value)
    }
    return seen
  }
  const COMPONENT = NS.sem + 'Component'
  const targeted = new Set(store.getQuads(null, NS.sh + 'targetClass', null, null).map((q) => q.object.value).filter((c) => c !== COMPONENT))
  const declarable = [...new Set(store.getQuads(null, NS.sem + 'slug', null, null).map((q) => q.subject.value))].filter(
    (c) => c !== COMPONENT && supers(c).has(COMPONENT),
  )
  const shaped = (c: string) => [...supers(c)].some((s) => targeted.has(s))
  const allowed = new Map(Object.values(NO_SHAPE).flatMap((group) => Object.keys(group).map((name) => [expand(name), name] as const)))

  it('every declarable component has a shape, or a reason it needs none', () => {
    const missing = declarable.filter((c) => !shaped(c) && !allowed.has(c)).sort()
    expect(missing).toEqual([])
  })

  it('lists no class that has a shape, or that is not a declarable component', () => {
    const stale = [...allowed].filter(([iri]) => shaped(iri) || !declarable.includes(iri)).map(([, name]) => name).sort()
    expect(stale).toEqual([])
  })
})

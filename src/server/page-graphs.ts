// The graphs a page needs (#209): a page's client loads them first and the rest in idle time, so it
// is interactive before it has every graph of the site. The build finds them from a render of the
// page with function rules, whose reads are traced: a graph is needed when it states a triple the
// page read (a subject and predicate a rule read for something shown), describes a rule that has
// output, or a node with output, or a class of one. Then it checks: the page rendered with only
// those graphs must be the page rendered with all of them, byte for byte, or it gets all of them.
import type { Quad } from '@rdfjs/types'
import { Parser } from 'n3'
import type { WideRead } from '../engine/context.ts'
import type { Engine } from '../engine/engine.ts'
import { superclasses } from '../engine/rules.ts'
import { NS, RDF_TYPE, RDFS_SUBCLASS } from '../ns.ts'
import type { GraphStore } from '../store/types.ts'
import { PAGE_GRAPHS_META, type PageGraphsIndex } from '../web/takeover.ts'

/** Which named graphs state what: by subject, and by subject and predicate. */
export interface GraphIndex {
  readonly names: readonly string[]
  readonly bySubject: ReadonlyMap<string, ReadonlySet<string>>
  readonly byStatement: ReadonlyMap<string, ReadonlySet<string>>
  /** The graphs that name a node as an object (a link to it, a rule's class, a shape's target). */
  readonly byObject: ReadonlyMap<string, ReadonlySet<string>>
  /** The graphs that name a node as the object of a predicate, by object and predicate. */
  readonly byObjectStatement: ReadonlyMap<string, ReadonlySet<string>>
  /** The graphs that state a triple with a predicate (what a query's pattern naming only its predicate reads). */
  readonly byPredicate: ReadonlyMap<string, ReadonlySet<string>>
  /** The classes: what is a class (owl:Class, rdfs:Class) or has an instance, with its direct superclasses. */
  readonly classes: ReadonlyMap<string, ReadonlySet<string>>
  /**
   * The graphs that declare what the app stores in the browser (docs/RETENTION.md §8.11): a
   * per:Policy, a nav:Dimension carried by a per: scope, a file kept (file:keptIn).
   */
  readonly declaring: ReadonlySet<string>
}

const CLASS_TYPES = new Set([NS.owl + 'Class', NS.rdfs + 'Class'])

/** A pattern a rule read outside its trace: subject, predicate, object (IRIs, or undefined); `wide`: it reads every triple that matches it (ReadAudit). */
export type AuditedRead = readonly [string | undefined, string | undefined, string | undefined, wide?: WideRead]

/** Index named Turtle graphs (name -> text) by the subjects and predicates they state. */
export function graphIndex(graphs: Record<string, string>): GraphIndex {
  const bySubject = new Map<string, Set<string>>()
  const byStatement = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, k: string, name: string) => {
    let s = m.get(k)
    if (!s) m.set(k, (s = new Set()))
    s.add(name)
  }
  const byObject = new Map<string, Set<string>>()
  const byObjectStatement = new Map<string, Set<string>>()
  const byPredicate = new Map<string, Set<string>>()
  const declaring = new Set<string>()
  const classes = new Map<string, Set<string>>()
  const classOf = (c: string) => {
    let s = classes.get(c)
    if (!s) classes.set(c, (s = new Set()))
    return s
  }
  for (const [name, text] of Object.entries(graphs)) {
    for (const q of new Parser().parse(text) as Quad[]) {
      const p = q.predicate.value
      add(byPredicate, p, name)
      if ((p === RDF_TYPE && q.object.value === NS.per + 'Policy') || (p === NS.nav + 'carriedBy' && q.object.value.startsWith(NS.per)) || p === NS.file + 'keptIn') declaring.add(name)
      if (q.object.termType === 'NamedNode') {
        // (What a style rule applies to is read by the stylesheet's compiler, which has every graph.)
        if (!q.predicate.value.startsWith(NS.sty)) add(byObject, q.object.value, name)
        add(byObjectStatement, q.object.value + ' ' + p, name)
        if (q.predicate.value === RDF_TYPE) classOf(q.object.value)
      }
      if (q.subject.termType !== 'NamedNode') continue
      add(bySubject, q.subject.value, name)
      add(byStatement, q.subject.value + ' ' + q.predicate.value, name)
      if (q.predicate.value === RDF_TYPE && CLASS_TYPES.has(q.object.value)) classOf(q.subject.value)
      if (q.predicate.value === RDFS_SUBCLASS && q.object.termType === 'NamedNode') classOf(q.subject.value).add(q.object.value), classOf(q.object.value)
    }
  }
  return { names: Object.keys(graphs), bySubject, byStatement, byObject, byObjectStatement, byPredicate, classes, declaring }
}

/**
 * The graphs a page rendered with function rules needs (by name, in the index's order), with
 * `always` (the graphs every page loads first). Reads made for the projection's own agent (the
 * viewer: every term's label in its languages, kept whether or not a page shows it) are not counted,
 * nor is what states a node that has output only from a rule evaluated whether or not it is shown
 * (sem:always: a translated label on any page of the site): the check against the full render says
 * whether the page needs them.
 */
export function neededGraphs(index: GraphIndex, engine: Engine, store: GraphStore, always: Iterable<string> = [], audited: Iterable<AuditedRead> = []): string[] {
  const need = new Set(always)
  const subjects = new Set<string>()
  // What a rule read that its trace does not record (src/engine/context.ts auditReads): by its
  // subject, or by its object (a link into a node from another graph).
  // A wide pattern that names only its predicate reads every triple with it (a view over the whole
  // graph: every component class and its renderings; every key binding, #721). Except rdf:type, which
  // nearly every graph states: like a pattern that names no predicate, it is left to the check.
  for (const [s, p, o, wide] of audited) {
    if (s !== undefined) for (const n of (p === undefined ? index.bySubject.get(s) : index.byStatement.get(s + ' ' + p)) ?? []) need.add(n)
    else if (o !== undefined) for (const n of (p === undefined ? index.byObject.get(o) : index.byObjectStatement.get(o + ' ' + p)) ?? []) need.add(n)
    else if (wide && p !== undefined && p !== RDF_TYPE) for (const n of index.byPredicate.get(p) ?? []) need.add(n)
  }
  for (const { subject, focus, predicates } of engine.tracedReads()) {
    if (focus === engine.agent.value) continue
    if (predicates.has('*')) subjects.add(subject)
    else for (const p of predicates) for (const n of index.byStatement.get(subject + ' ' + p) ?? []) need.add(n)
  }
  const f = store.factory
  const supers = superclasses(store)
  for (const { rule, focus } of engine.produced()) {
    subjects.add(rule.iri).add(rule.slot)
    if (!rule.always) subjects.add(focus)
    for (const q of store.match(f.namedNode(focus), f.namedNode(RDF_TYPE), null)) for (const c of supers(q.object.value)) subjects.add(c)
  }
  for (const s of subjects) for (const n of index.bySubject.get(s) ?? []) need.add(n)
  // A text's values travel together: a graph needed that states a value of a translated text (an
  // rdfs:label, a c:label, a text with an l10n: twin) brings every graph that states that text, so a
  // node never has its translations without its source text, or the reverse. Shown before the rest
  // arrives (a window remembered open, a page reached meanwhile), it would pick from what is there:
  // a translation in another language than the viewer's (#589).
  const texts = new Set([NS.rdfs + 'label', NS.c + 'label', ...store.match(null, f.namedNode(NS.l10n + 'pickedAs'), null).map((q) => q.subject.value)])
  for (let grew = true; grew; ) {
    grew = false
    for (const [statement, names] of index.byStatement) {
      if (names.size < 2 || !texts.has(statement.slice(statement.indexOf(' ') + 1))) continue
      if (![...names].some((n) => need.has(n)) || [...names].every((n) => need.has(n))) continue
      for (const n of names) need.add(n)
      grew = true
    }
  }
  return index.names.filter((n) => need.has(n))
}

/**
 * What a client that has only some of the graphs needs for a node it places on a page that its
 * graphs did not render (a dialog opened, a tab chosen, a window shown, a link's target): by node,
 * the graphs it takes in at once (src/web/page-graphs.ts), so what it shows is what a client with
 * every graph shows.
 *
 * - A class: the graphs that state it or one of its superclasses, and the framework's graphs that
 *   name it (`framework`: its renderings, its shapes, the layers' rules for it). The client asks for
 *   it when it places an instance of a class none of its graphs state.
 * - A node described in a graph other than the graphs that name it (a page's content, named by the
 *   app's switch; a text's translations): the graphs that state it. The client asks for it when it
 *   places a node none of its graphs state.
 */
export function placedGraphs(index: GraphIndex, framework: (name: string) => boolean): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const order = (need: Set<string>) => index.names.filter((n) => need.has(n))
  for (const [c] of index.classes) {
    const need = new Set<string>()
    for (const n of index.byObject.get(c) ?? []) if (framework(n)) need.add(n)
    const seen = new Set<string>()
    const todo = [c]
    while (todo.length) {
      const k = todo.pop()!
      if (seen.has(k)) continue
      seen.add(k)
      for (const n of index.bySubject.get(k) ?? []) need.add(n)
      todo.push(...(index.classes.get(k) ?? []))
    }
    if (need.size) out[c] = order(need)
  }
  for (const [node, described] of index.bySubject) {
    if (out[node]) continue
    const named = index.byObject.get(node)
    if (named && [...named].some((n) => !described.has(n))) out[node] = order(new Set(described))
  }
  return out
}

/** The <meta> naming a page's graphs. */
export function pageGraphsMeta(names: readonly string[]): string {
  return `<meta name="${PAGE_GRAPHS_META}" content="${names.join(' ').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
}

/**
 * The graphs each page names (by its address), and what a node placed later needs (placedGraphs), as
 * the build writes them in one file (PAGE_GRAPHS_INDEX).
 */
export function encodePageGraphs(pages: Record<string, readonly string[]>, placed: Record<string, readonly string[]> = {}, declaring: readonly string[] = []): PageGraphsIndex {
  const graphs = [...new Set([...Object.values(pages).flat(), ...Object.values(placed).flat(), ...declaring])].sort()
  const at = new Map(graphs.map((g, i) => [g, i]))
  const sets: string[] = []
  const known = new Map<string, number>()
  const encode = (names: readonly string[]) => {
    const bits = new Array<number>(Math.ceil(graphs.length / 4)).fill(0)
    for (const n of names) bits[at.get(n)! >> 2]! |= 1 << (at.get(n)! & 3)
    const set = bits.map((b) => b.toString(16)).join('')
    if (!known.has(set)) known.set(set, sets.push(set) - 1)
    return known.get(set)!
  }
  const byKey = (a: [string, unknown], b: [string, unknown]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  const out: Record<string, number> = {}
  for (const [path, names] of Object.entries(pages).sort(byKey)) out[path] = encode(names)
  const nodes: Record<string, number> = {}
  for (const [node, names] of Object.entries(placed).sort(byKey)) nodes[node] = encode(names)
  return { graphs, sets, pages: out, ...(Object.keys(nodes).length && { nodes }), ...(declaring.length && { declaring: encode(declaring) }) }
}

// What a reader of a fragmented collection sees (docs/RETENTION.md §9.4): every rule, view and reaction
// that reads a fragmented collection's graph is classified once, from its SPARQL, as a windowed or a
// whole reader of it. (A summary reader reads fragment nodes, not the graph, so it is no reader of it
// here; a partial one says so in the graph, ret:partial, which its caller asks.)
//
// A collection's members are in a graph of their own, read only through GRAPH, so what reads them is in
// the text. A reader is windowed when every pattern it matches in that graph has as subject one of:
//   - `$this` or `$member` (the focus, or the member of a member-wise rule), unless the pattern lists the
//     collection's members (tree:member: the focus may be the collection),
//   - a variable a window shows (`?window ret:shows ?m`, outside the graph),
//   - the target of a ret:follows link of one of those (one hop),
//   - an IRI that is not a member (minted under the collection) nor the collection itself.
// Anything else (a variable the patterns bind otherwise, a blank node, a path of more than one step, a
// member named in the text) can reach members out of memory: a whole reader.
//
// A variable graph (GRAPH ?g) is no read of a collection: it ranges over whatever named graphs are in
// memory (an inspector, a walkthrough's check that a triple is in no named graph), as ret:partial does.
// A reader that means a collection names its graph.
import { type Group, type Item, type Node, parseQuery, type Path, type Triple } from '../view/sparql.ts'

const RET = 'https://semblance.dev/ns/retention#'
const TREE_MEMBER = 'https://w3id.org/tree#member'

/** A fragmented collection as the classification needs it. */
export interface Readable {
  /** The collection's IRI (members are minted under it). */
  iri: string
  /** The graph its members are in. */
  graph: string
  /** Its ret:follows links. */
  follows: readonly string[]
}

export type ReaderKind = 'windowed' | 'whole'

/**
 * How a query reads each fragmented collection it reads at all (collections it does not read are not
 * in the result). A query that does not parse is a whole reader of every collection whose graph its
 * text names.
 */
export function classify(text: string, collections: readonly Readable[], prefixes: Map<string, string> = new Map()): Map<string, ReaderKind> {
  const out = new Map<string, ReaderKind>()
  if (!collections.length || !/\bGRAPH\b/i.test(text)) return out
  let where: Group
  try {
    where = parseQuery(text.replace(/\$this\b/g, '?this').replace(/\$member\b/g, '?member'), prefixes).select.where
  } catch {
    for (const c of collections) if (text.includes(`<${c.graph}>`)) out.set(c.iri, 'whole')
    return out
  }
  const shown = new Set<string>(['this', 'member'])
  collectShown(where, shown)
  for (const c of collections) {
    const blocks: Group[] = []
    graphBlocks(where, c.graph, blocks)
    if (!blocks.length) continue
    // Follows targets: one hop from what is shown, inside the collection's graph.
    const allowed = new Set(shown)
    const follows = new Set(c.follows)
    for (const b of blocks)
      for (const t of triplesOf(b))
        if (t.s.k === 'var' && shown.has(t.s.v) && t.o.k === 'var' && isLink(t.p) && follows.has((t.p as { iri: string }).iri)) allowed.add(t.o.v)
    let whole = false
    for (const b of blocks) {
      if (whole) break
      for (const t of triplesOf(b)) if (!windowed(t, allowed, c)) (whole = true)
      if (subselectsIn(b)) whole = true
    }
    out.set(c.iri, whole ? 'whole' : 'windowed')
  }
  return out
}

/** Variables a window shows: objects of ret:shows, anywhere outside a graph block. */
function collectShown(g: Group, into: Set<string>) {
  walk(g, (it) => {
    if (it.k === 'graph') return false
    if (it.k === 'triples') for (const t of it.triples) if (isLink(t.p) && (t.p as { iri: string }).iri === RET + 'shows' && t.o.k === 'var') into.add(t.o.v)
    return true
  })
}

/**
 * The groups inside GRAPH <graph>, anywhere in the query. One inside a subquery
 * counts as a whole read (its variables are its own, not what the window shows outside it): a group
 * with no items stands for it.
 */
function graphBlocks(g: Group, graph: string, into: Group[], nested = false) {
  for (const it of g.items) {
    if (it.k === 'graph' && it.name.k === 'iri' && it.name.v === graph) {
      into.push(nested ? WHOLE : it.g)
      continue
    }
    if (it.k === 'select') graphBlocks(it.q.where, graph, into, true)
    else if (it.k === 'union') for (const x of it.gs) graphBlocks(x, graph, into, nested)
    else if (it.k === 'filter' || it.k === 'bind') for (const e of it.e.exists) graphBlocks(e.g, graph, into, nested)
    else if ('g' in it) graphBlocks(it.g, graph, into, nested)
  }
}

/** A read no window bounds (see graphBlocks). */
const WHOLE: Group = { items: [{ k: 'triples', triples: [{ s: { k: 'bnode', v: 'whole' }, p: { k: 'var', v: 'p' }, o: { k: 'var', v: 'o' } }], at: 0, end: 0 }], at: 0, end: 0 }

/** Every triple pattern in a group, nested groups included (the graph's own block). */
function triplesOf(g: Group): Triple[] {
  const out: Triple[] = []
  walk(g, (it) => {
    if (it.k === 'triples') out.push(...it.triples)
    return true
  })
  return out
}

function subselectsIn(g: Group): boolean {
  let found = false
  walk(g, (it) => {
    if (it.k === 'select') found = true
    return !found
  })
  return found
}

function isLink(p: Node | Path): boolean {
  return 'k' in p && p.k === 'link'
}

function windowed(t: Triple, allowed: Set<string>, c: Readable): boolean {
  // One step: a path of more steps (or against the link) reaches past the member's own triples.
  const k = t.p.k
  if (k !== 'link' && k !== 'var') return false
  const p = k === 'link' ? (t.p as { iri: string }).iri : undefined
  const s = t.s
  if (s.k === 'var') return allowed.has(s.v) && p !== TREE_MEMBER
  if (s.k === 'iri') return s.v !== c.iri && !s.v.startsWith(c.iri + '/~')
  return false
}

/** Visit every item, depth first; `visit` returns false to skip an item's children. */
function walk(g: Group, visit: (it: Item) => boolean) {
  for (const it of g.items) {
    if (!visit(it)) continue
    switch (it.k) {
      case 'group':
      case 'optional':
      case 'minus':
      case 'lateral':
      case 'service':
      case 'graph':
        walk(it.g, visit)
        break
      case 'union':
        for (const x of it.gs) walk(x, visit)
        break
      case 'select':
        walk(it.q.where, visit)
        break
      case 'filter':
      case 'bind':
        for (const e of it.e.exists) walk(e.g, visit)
        break
    }
  }
}

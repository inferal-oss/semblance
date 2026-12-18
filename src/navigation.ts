// Navigation (ontology/layers/navigation.ttl): where we are is graph data. A
// nav:Location groups the dimensions of one mounted app; each dimension says
// which node and property hold it, where it is carried (the URL's fragment or
// query; storage scopes, which the persistence effect writes), whether a change
// makes history, and when it applies. This host effect reads the URL into the
// graph before the first projection, writes the graph back to the URL after input
// changes (coalesced, one history step per change), turns Back, Forward and typed
// URLs into nav:Navigate events, and brings a followed target into view.
import { md5 } from './components/data.ts'
import type { NamedNode, Quad, Term } from '@rdfjs/types'
import type { ReactionFn } from './behaviour/events.ts'
import type { EventBus } from './behaviour/events.ts'
import type { FnRule, RuleContext } from './engine/context.ts'
import { NAV_GRAPH, NS, RDF_FIRST, RDF_NIL, RDF_REST, RDF_TYPE, SEM, XSD_BOOLEAN, XSD_INTEGER } from './ns.ts'
import type { Delta } from './rdf.ts'
import type { Runtime } from './runtime.ts'
import type { Factory, GraphStore } from './store/types.ts'
import { motionCalmed } from './layers/motion.ts'

const NAV = NS.nav
const C = NS.c
const SH = NS.sh
const RDFS_RANGE = NS.rdfs + 'range'
const PATH = NAV + 'Path'
const FRAGMENT = NAV + 'Fragment'
const URL_CARRIERS = new Set([PATH, FRAGMENT, NAV + 'Query'])
const GO_TO = NAV + 'goTo'

// --- the model, read from the graph ----------------------------------------------------------

/** What the model reads through: the store's default graph, or a rule's view. */
export interface Reader {
  f: Factory
  match(s: Term | null, p: string | null, o: Term | null): Quad[]
}

export interface Dimension {
  iri: string
  subject: NamedNode
  property: string
  /** Its name in a query string. */
  key: string
  keyProperty: string
  /** Spelled as prefixed names rather than by key. */
  prefixed: boolean
  /** Carrier IRIs, best rank first. */
  carriers: string[]
  makesHistory: boolean
  /** A change of it is another place, which starts at the top (nav:scroll; default: where the path or the fragment spells it). */
  startsAtTop: boolean
  parent?: string
  when: Term[]
  target: boolean
  /** Its values are terms of the vocabulary (nav:showsTerms): a link to a term no component shows goes here. */
  terms: boolean
  /** The part of the address that spells it: the path when it is carried there, else the fragment (else none). */
  spelledIn?: string
  /** The value the address leaves unspelled (nav:implicit: the language a site is in by default). */
  implicit?: Term
  /** Its values are shown one at a time in one place (nav:rendersInPlace): a build renders them in one runtime. */
  inPlace: boolean
}

export interface Location {
  iri: string
  root?: string
  dimensions: Dimension[]
  /** Where its paths start (nav:base), ending with '/'. */
  base: string
  /** Whether any dimension is carried by the path (nav:Path): its addresses are paths. */
  paths: boolean
}

const one = (r: Reader, s: Term, p: string) => r.match(s, p, null)[0]?.object
const list = (r: Reader, head: Term | undefined): Term[] => {
  const out: Term[] = []
  for (let n = head; n && n.value !== RDF_NIL && out.length < 1000; n = one(r, n, RDF_REST)) {
    const first = one(r, n, RDF_FIRST)
    if (first) out.push(first)
  }
  return out
}
const localName = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1)
const same = (a: Term | undefined, b: Term | undefined) => !!a && !!b && a.termType === b.termType && a.value === b.value

/** The locations declared in the graph, with their dimensions in order. */
export function readLocations(r: Reader): Location[] {
  const rank = (carrier: string) => Number(one(r, r.f.namedNode(carrier), NAV + 'rank')?.value ?? 99)
  const locations = r.match(null, RDF_TYPE, r.f.namedNode(NAV + 'Location')).map(({ subject: loc }) => {
    const dimensions = list(r, one(r, loc, NAV + 'dimensions'))
      .filter((d): d is NamedNode => d.termType === 'NamedNode')
      .flatMap((d): Dimension[] => {
        const subject = one(r, d, NAV + 'subject')
        const property = one(r, d, NAV + 'property')?.value
        if (subject?.termType !== 'NamedNode' || !property) return []
        const types = r.match(d, RDF_TYPE, null).map((q) => q.object.value)
        const carriers = r
          .match(d, NAV + 'carriedBy', null)
          .map((q) => q.object.value)
          .sort((a, b) => rank(a) - rank(b))
        return [
          {
            iri: d.value,
            subject,
            property,
            key: one(r, d, NAV + 'key')?.value ?? localName(property),
            keyProperty: one(r, d, NAV + 'keyProperty')?.value ?? SEM.slug,
            prefixed: one(r, d, NAV + 'spelling')?.value === NAV + 'PrefixedName',
            carriers,
            makesHistory: one(r, d, NAV + 'history')?.value !== NAV + 'NoHistory',
            startsAtTop: startsAtTop(one(r, d, NAV + 'scroll')?.value, types, carriers),
            parent: one(r, d, NAV + 'parent')?.value,
            when: r.match(d, NAV + 'when', null).map((q) => q.object),
            target: types.includes(NAV + 'TargetDimension'),
            terms: one(r, d, NAV + 'showsTerms')?.value === 'true',
            implicit: one(r, d, NAV + 'implicit'),
            inPlace: one(r, d, NAV + 'rendersInPlace')?.value === 'true',
          },
        ]
      })
      .map((d) => ({ ...d, spelledIn: d.target ? (d.carriers.includes(FRAGMENT) ? FRAGMENT : undefined) : d.carriers.includes(PATH) ? PATH : d.carriers.includes(FRAGMENT) ? FRAGMENT : undefined }))
    const base = one(r, loc, NAV + 'base')?.value ?? '/'
    return { iri: loc.value, root: one(r, loc, NAV + 'root')?.value, dimensions, base: base.endsWith('/') ? base : base + '/', paths: dimensions.some((d) => d.spelledIn === PATH) }
  })
  return locations.sort((a, b) => a.iri.localeCompare(b.iri))
}

/** Prefixes for spelling IRIs: the framework's, and those the graph declares (sh:declare). */
function prefixMap(r: Reader): [string, string][] {
  const out: [string, string][] = Object.entries(NS)
  for (const q of r.match(null, SH + 'prefix', null)) {
    const ns = one(r, q.subject, SH + 'namespace')?.value
    if (ns && !out.some(([p]) => p === q.object.value)) out.push([q.object.value, ns])
  }
  // Longest namespace first, so the most specific prefix spells an IRI.
  return out.sort((a, b) => b[1].length - a[1].length)
}

export type Values = Map<string, Term>

/** The location's current values, from the graph. */
export function currentValues(r: Reader, loc: Location): Values {
  const out: Values = new Map()
  for (const d of loc.dimensions) {
    const v = one(r, d.subject, d.property)
    if (v) out.set(d.iri, v)
  }
  return out
}

/** Whether a dimension applies under these values (its parent chain has matching values). */
export function inScope(r: Reader, loc: Location, d: Dimension, values: Values, depth = 0): boolean {
  if (d.target) {
    const v = values.get(d.iri)
    if (!v || v.termType !== 'NamedNode') return false
    const needs = shows(r, loc, v)
    return !!needs && [...needs].every(([dim, val]) => same(values.get(dim), val))
  }
  if (!d.parent) return true
  const parent = loc.dimensions.find((p) => p.iri === d.parent)
  if (!parent || depth > 16) return false
  return d.when.some((w) => same(w, values.get(parent.iri))) && inScope(r, loc, parent, values, depth + 1)
}

// --- spelling values as URL text, and reading them back ----------------------------------------

function spell(r: Reader, d: Dimension, v: Term): string {
  if (v.termType === 'Literal') return v.value
  if (d.target) return one(r, v, NAV + 'anchor')?.value ?? localName(v.value)
  const key = d.prefixed ? undefined : (one(r, v, d.keyProperty) ?? one(r, v, SEM.slug))
  if (key?.termType === 'Literal') return key.value
  for (const [p, ns] of prefixMap(r)) if (v.value.startsWith(ns) && /^[\w-]+$/.test(v.value.slice(ns.length))) return `${p}:${v.value.slice(ns.length)}`
  return v.value
}

/** A value spelled `text` for a dimension, if there is one (unknown text: undefined). */
function unspell(r: Reader, loc: Location, d: Dimension, text: string): Term | undefined {
  const f = r.f
  const exists = (t: NamedNode) => r.match(t, null, null).length > 0
  if (d.target) {
    const byAnchor = least(r.match(null, NAV + 'anchor', f.literal(text)).map((q) => q.subject))
    if (byAnchor) return byAnchor
    // In the vocabularies, longest namespace first (then by IRI); one that is shown wins.
    const expanded = text.includes(':') && expand(r, text)
    // Each candidate with the longest namespace that makes it.
    const made = new Map<string, number>()
    for (const [, ns] of text.includes(':') ? [] : prefixMap(r)) made.set(ns + text, Math.max(made.get(ns + text) ?? 0, ns.length))
    if (expanded) made.set(expanded, 0)
    // Only text an IRI can end with (an unknown or malformed segment names nothing).
    const found = /^[\w.~:-]+$/.test(text) ? [...made.keys()].map((c) => f.namedNode(c)).filter(exists) : []
    found.sort((a, b) => made.get(b.value)! - made.get(a.value)! || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
    return found.find((t) => shows(r, loc, t)) ?? found[0]
  }
  const range = one(r, f.namedNode(d.property), RDFS_RANGE)?.value
  if (range?.startsWith(NS.xsd)) {
    if (range === XSD_BOOLEAN) return text === 'true' || text === 'false' ? f.literal(text, f.namedNode(XSD_BOOLEAN)) : undefined
    if (range === XSD_INTEGER) return /^-?\d+$/.test(text) ? f.literal(text, f.namedNode(XSD_INTEGER)) : undefined
    return f.literal(text, f.namedNode(range))
  }
  const typed = (t: Term) => !range || r.match(t, RDF_TYPE, f.namedNode(range)).length > 0
  for (const p of d.prefixed ? [] : new Set([d.keyProperty, SEM.slug])) {
    const hit = least(r.match(null, p, f.literal(text)).map((q) => q.subject).filter(typed))
    if (hit) return hit
  }
  const iri = expand(r, text)
  if (iri && exists(f.namedNode(iri)) && typed(f.namedNode(iri))) return f.namedNode(iri)
  // A literal-valued dimension without a declared range takes text as it comes.
  const current = one(r, d.subject, d.property)
  return current?.termType === 'Literal' ? f.literal(text) : undefined
}

/** The least of some terms that are IRIs, by IRI (a choice among equals that does not depend on store order). */
function least(terms: Term[]): NamedNode | undefined {
  let out: NamedNode | undefined
  for (const t of terms) if (t.termType === 'NamedNode' && (!out || t.value < out.value)) out = t
  return out
}

function expand(r: Reader, text: string): string | undefined {
  const m = /^([a-zA-Z][\w-]*):([\w-]+)$/.exec(text)
  if (!m) return undefined
  return prefixMap(r).find(([p]) => p === m[1])?.[1]?.concat(m[2]!)
}

/** Fragment segments keep ':' readable; everything else that needs it is escaped. */
const segment = (s: string) => encodeURIComponent(s).replaceAll('%3A', ':').replaceAll('%40', '@')

/** The dimensions a carrier carries, parents before their children, the target last. */
function ordered(loc: Location, carrier: string): Dimension[] {
  // The path and the fragment each spell the dimensions they are the address part of (spelledIn).
  const carried = loc.dimensions.filter((d) => (carrier === PATH || carrier === FRAGMENT ? d.spelledIn === carrier : d.carriers.includes(carrier)))
  const out: Dimension[] = []
  const visit = (parent: string | undefined) => {
    for (const d of carried) if (!d.target && d.parent === parent && !out.includes(d)) out.push(d), visit(d.iri)
  }
  visit(undefined)
  for (const d of carried) if (!out.includes(d) && !d.target) out.push(d) // a parent not carried here
  return [...out, ...carried.filter((d) => d.target)]
}

/**
 * The location as URL text: the path (when the location has one: its base and a segment and a
 * slash per dimension), the fragment (with '#') and the query parameters it sets.
 */
export function spellAddress(r: Reader, loc: Location, values: Values): { path: string; fragment: string; query: Map<string, string | undefined> } {
  const spelled = (carrier: string) =>
    ordered(loc, carrier)
      .filter((d) => values.has(d.iri) && !same(d.implicit, values.get(d.iri)) && inScope(r, loc, d, values))
      .map((d) => segment(spell(r, d, values.get(d.iri)!)))
  const parts = spelled(FRAGMENT)
  const query = new Map<string, string | undefined>()
  for (const d of ordered(loc, NAV + 'Query')) query.set(d.key, values.has(d.iri) && inScope(r, loc, d, values) ? spell(r, d, values.get(d.iri)!) : undefined)
  const path = loc.paths ? loc.base + spelled(PATH).map((p) => p + '/').join('') : ''
  return { path, fragment: parts.length ? '#' + parts.join('/') : '', query }
}

/** The location's address as links spell it: the path and the fragment ('#' alone when there is neither). */
export function linkAddress(spelled: { path: string; fragment: string }): string {
  return spelled.path + spelled.fragment || '#'
}

/** The segments of a path under a base (none when it is not under it); a trailing index.html is not one. */
function pathSegments(pathname: string, base: string): string[] {
  const path = pathname.replace(/\/index\.html?$/, '/')
  const under = path === base.slice(0, -1) ? '' : path.startsWith(base) ? path.slice(base.length) : undefined
  return under === undefined ? [] : decodeSegments(under)
}

const decodeSegments = (text: string) =>
  text
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s)
      } catch {
        return s
      }
    })

/** One segment of an address, and the dimensions that may read it. */
interface Segment {
  text: string
  /** 0: the path, 1: the fragment. A reading stops at the first segment of its part no dimension reads. */
  part: number
  dims: Dimension[]
}

/** The query parameter `key` as a form decodes it ('+' is a space), the first one; null when absent. */
function queryParam(search: string, key: string): string | null {
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s.replaceAll('+', ' '))
    } catch {
      return s.replaceAll('+', ' ')
    }
  }
  for (const pair of search.replace(/^\?/, '').split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    if (decode(eq < 0 ? pair : pair.slice(0, eq)) === key) return eq < 0 ? '' : decode(pair.slice(eq + 1))
  }
  return null
}

/**
 * What a URL says (its path, query and fragment): values for the dimensions it carries that apply,
 * plus, for a target, the values that show it. Each segment is read by the first dimension (in the
 * part's order) that knows its text, is not read by an earlier segment, and is opened by earlier
 * segments (each parent on its way up is known by one of them as a value it applies under). The
 * first segment of a part nothing reads ends the part; it may name the target. Unknown text is
 * ignored. The SPARQL twin of this reading is nav:Follow's.
 */
export function readAddress(r: Reader, loc: Location, address: string): Values {
  const url = new URL(address || '', 'https://semblance.invalid/')
  const fragment = decodeSegments(url.hash.slice(1))
  const pathDims = ordered(loc, PATH)
  const fragmentDims = ordered(loc, FRAGMENT)
  // A fragment that spells what the path carries is an address from before paths (#docs/rules):
  // it is read whole, path dimensions first, and the path is not.
  const legacy = fragment.length > 0 && pathDims.some((d) => !d.parent && unspell(r, loc, d, fragment[0]!))
  const segments: Segment[] = legacy
    ? fragment.map((text) => ({ text, part: 1, dims: [...pathDims, ...fragmentDims] }))
    : [...pathSegments(url.pathname, loc.base).map((text) => ({ text, part: 0, dims: pathDims })), ...fragment.map((text) => ({ text, part: 1, dims: fragmentDims }))]
  const known = new Map<string, Term | undefined>()
  const knows = (k: number, d: Dimension) => {
    const at = k + ' ' + d.iri
    if (!known.has(at)) known.set(at, !d.target && segments[k]!.dims.includes(d) ? unspell(r, loc, d, segments[k]!.text) : undefined)
    return known.get(at)
  }
  const byIri = (iri: string) => loc.dimensions.find((x) => x.iri === iri)
  // Opened before segment k: each parent on the way up is known by an earlier segment as a value its child applies under.
  const opened = (k: number, d: Dimension) => {
    for (let x: Dimension = d, n = 0; x.parent; n++) {
      const y = byIri(x.parent)
      if (!y || n > 16) return false
      const child = x
      if (!segments.some((_, j) => j < k && child.when.some((w) => same(w, knows(j, y))))) return false
      x = y
    }
    return true
  }
  const fresh = (k: number, d: Dimension) => !segments.some((_, j) => j < k && knows(j, d))
  const values: Values = new Map()
  const stopped = new Set<number>()
  segments.forEach((seg, k) => {
    if (stopped.has(seg.part)) return
    const d = seg.dims.find((x) => !x.target && knows(k, x) && opened(k, x) && fresh(k, x))
    if (d) return void values.set(d.iri, knows(k, d)!)
    stopped.add(seg.part)
    const target = seg.dims.find((x) => x.target)
    const v = target && unspell(r, loc, target, seg.text)
    if (!target || !v) return
    values.set(target.iri, v)
    for (const [dim, val] of shows(r, loc, v) ?? []) values.set(dim, val)
  })
  // What the address leaves unspelled, it says by leaving it out (/components/ is in English): each
  // parent on the way up has, read or left out, a value its child applies under.
  const read = new Map(values)
  const valueOf = (y: Dimension) => read.get(y.iri) ?? y.implicit
  for (const d of [...pathDims, ...fragmentDims]) {
    if (d.target || !d.implicit || read.has(d.iri)) continue
    let applies = true
    for (let x: Dimension = d, n = 0; applies && x.parent; n++) {
      const y = byIri(x.parent)
      applies = !!y && n <= 16 && x.when.some((w) => same(w, valueOf(y)))
      if (y) x = y
    }
    if (applies) values.set(d.iri, d.implicit)
  }
  for (const d of ordered(loc, NAV + 'Query')) {
    const text = queryParam(url.search, d.key)
    const v = text !== null && !d.target && !values.has(d.iri) ? unspell(r, loc, d, text) : undefined
    if (v) values.set(d.iri, v)
  }
  // Values whose dimension does not apply under what was read (and where we are for the rest) are dropped.
  const merged = new Map([...currentValues(r, loc), ...values])
  for (const d of loc.dimensions) if (values.has(d.iri) && !d.target && !inScope(r, loc, d, merged)) values.delete(d.iri)
  return values
}

// --- where a resource is shown ---------------------------------------------------------------------

/** The way down from the location's root to `resource`: each container, the part it holds, and through what. */
interface Step {
  parent: Term
  child: Term
  via: string
}

/**
 * Walk up the component tree from `resource` (nav:ContainmentProperty; lists through their
 * members) to the location's root, breadth first so the shortest way wins. Undefined when the
 * resource is not under the root.
 */
function pathTo(r: Reader, loc: Location, resource: Term): Step[] | undefined {
  const f = r.f
  const containment = (p: Term) => r.match(p, RDF_TYPE, f.namedNode(NAV + 'ContainmentProperty')).length > 0
  const parents = (x: Term): { parent: Term; via: string }[] => {
    const out: { parent: Term; via: string }[] = []
    const holders = [x]
    for (const cell of r.match(null, RDF_FIRST, x)) {
      let head = cell.subject
      for (let i = 0, prev; i < 10_000 && (prev = r.match(null, RDF_REST, head)[0]); i++) head = prev.subject
      holders.push(head)
    }
    for (const h of holders) for (const q of r.match(null, null, h)) if (q.subject.termType === 'NamedNode' && containment(q.predicate)) out.push({ parent: q.subject, via: q.predicate.value })
    return out
  }
  // Each node remembers how it was reached.
  const from = new Map<string, { node: Term; up?: string; via?: string }>([[resource.value, { node: resource }]])
  const queue: Term[] = [resource]
  let reached: string | undefined = loc.root ? undefined : resource.value
  while (queue.length && !reached && from.size < 20_000) {
    const x = queue.shift()!
    for (const { parent, via } of parents(x)) {
      if (from.has(parent.value)) continue
      from.set(parent.value, { node: parent, up: x.value, via })
      if (parent.value === loc.root) {
        reached = parent.value
        break
      }
      queue.push(parent)
    }
  }
  if (!reached) return undefined
  const steps: Step[] = []
  for (let at = from.get(reached)!; at.up; at = from.get(at.up)!) steps.push({ parent: at.node, child: from.get(at.up)!.node, via: at.via! })
  return steps
}

/**
 * The dimension values that show `resource` under the location: at each c:Switch case on the
 * way down, the value of the dimension the switch follows. Undefined when it is not under the root.
 */
export function shows(r: Reader, loc: Location, resource: Term): Values | undefined {
  const steps = pathTo(r, loc, resource)
  if (!steps) return undefined
  const values: Values = new Map()
  for (const { parent, child } of steps) {
    const when = one(r, child, C + 'when')
    if (!when || r.match(parent, C + 'cases', null).length === 0) continue
    const controls = one(r, parent, C + 'controls')
    const property = one(r, parent, C + 'property')?.value
    const d = loc.dimensions.find((d) => !d.target && same(d.subject, controls) && d.property === property)
    if (d) values.set(d.iri, when)
  }
  return values
}

const isA = (r: Reader, node: Term, cls: string) => {
  const seen = new Set<string>()
  const todo = r.match(node, RDF_TYPE, null).map((q) => q.object.value)
  while (todo.length) {
    const c = todo.pop()!
    if (c === cls) return true
    if (seen.has(c) || seen.size > 256) continue
    seen.add(c)
    for (const q of r.match(r.f.namedNode(c), NS.rdfs + 'subClassOf', null)) todo.push(q.object.value)
  }
  return false
}

/**
 * The rest of what shows `resource`, beyond the location's dimensions: on the way down, each
 * container that hides what it holds until told (nav:reveal on its class: a tab selected, an item
 * expanded, a window opened) is told. Written when a link to it is followed.
 */
export function opening(r: Reader, loc: Location, resource: Term): Delta {
  const f = r.f
  const delta: Delta = { add: [], remove: [] }
  const reveals = r.match(null, NAV + 'reveal', null).flatMap((q) => {
    const via = one(r, q.object, NAV + 'via')?.value
    const sets = one(r, q.object, NAV + 'sets')?.value
    return via && sets ? [{ cls: q.subject.value, via, sets, value: one(r, q.object, NAV + 'value') }] : []
  })
  for (const { parent, child, via } of pathTo(r, loc, resource) ?? []) {
    for (const rv of reveals) {
      if (rv.via !== via || !isA(r, parent, rv.cls)) continue
      const value = rv.value ?? child
      const now = r.match(parent, rv.sets, null)
      if (now.length === 1 && same(now[0]!.object, value)) continue
      delta.remove.push(...now)
      delta.add.push(f.quad(parent as Quad['subject'], f.namedNode(rv.sets), value as Quad['object']))
    }
  }
  return delta
}

/** The address (path and fragment) of the location that shows `resource`, with it as the target. */
export function addressOf(r: Reader, resource: Term, keeps?: Set<string>): string | undefined {
  const locations = readLocations(r)
  for (const loc of locations) {
    const needs = shows(r, loc, resource)
    if (!needs) continue
    // A resource that is a whole case of a switch (a page) is shown by the values alone: there is
    // nothing within it to bring into view, so the address names no target (#home, not #home/home).
    const last = pathTo(r, loc, resource)?.at(-1)
    const whole = !!last && !!one(r, last.parent, C + 'when')
    const target = loc.dimensions.find((d) => d.target && d.carriers.includes(NAV + 'Fragment'))
    if (target && !whole) needs.set(target.iri, resource)
    return linkAddress(spellAddress(r, loc, kept(r, loc, needs, keeps)))
  }
  if (resource.termType !== 'NamedNode') return undefined
  // A term no component shows (a class, a property): the dimension whose values are terms (nav:showsTerms),
  // with the values its parents need (nav:when), e.g. #reference/c:List. Else a value no component
  // shows: the dimension whose property's range it is an instance of (a change on the Changes page).
  const term = isTerm(r, resource)
  for (const loc of locations) {
    const d = term
      ? loc.dimensions.find((x) => x.terms && x.spelledIn !== undefined)
      : loc.dimensions.find((x) => !x.terms && !x.target && x.spelledIn !== undefined && isValueOf(r, x, resource))
    if (!d) continue
    const values: Values = new Map([[d.iri, resource]])
    for (let at: Dimension | undefined = d, n = 0; at?.parent && n < 16; n++) {
      const parent = loc.dimensions.find((x) => x.iri === at!.parent)
      if (parent && at.when[0]) values.set(parent.iri, at.when[0])
      at = parent
    }
    return linkAddress(spellAddress(r, loc, kept(r, loc, values, keeps)))
  }
  return undefined
}

/**
 * The values a link needs, and where we are for the rest: the current value of each top-level
 * path dimension they leave open. Those dimensions go into `keeps`.
 */
function kept(r: Reader, loc: Location, values: Values, keeps?: Set<string>): Values {
  for (const d of loc.dimensions) {
    if (d.spelledIn !== PATH || d.parent || d.target || values.has(d.iri)) continue
    const v = one(r, d.subject, d.property)
    if (!v) continue
    keeps?.add(d.iri)
    values.set(d.iri, v)
  }
  return values
}

/**
 * The pages a build may render one after another in one runtime: an address with the values of
 * the dimensions shown in place (nav:rendersInPlace) left out. Addresses with the same key differ
 * only in those.
 */
export function inPlaceKey(r: Reader, loc: Location, address: string): string | undefined {
  const values = readAddress(r, loc, address)
  const inPlace = loc.dimensions.filter((d) => d.inPlace && values.has(d.iri))
  if (!inPlace.length) return undefined
  for (const d of inPlace) values.delete(d.iri)
  return spellAddress(r, loc, values).path
}

/**
 * Where every location's paths start (nav:base): "/", or an app served under a path ("/docs/app/").
 * Relative URLs in the app's data (an image's "photos/a.jpg") resolve there too, on every page
 * (Runtime.urlBase): an app without one is a single document, whose URLs resolve against itself.
 */
export function setBase(store: GraphStore, base: string): void {
  const f = store.factory
  const value = base.endsWith('/') ? base : base + '/'
  for (const { subject } of store.match(null, f.namedNode(RDF_TYPE), f.namedNode(NAV + 'Location'), f.defaultGraph())) {
    for (const q of store.match(subject, f.namedNode(NAV + 'base'), null, f.defaultGraph())) store.delete(q)
    store.add(f.quad(subject, f.namedNode(NAV + 'base'), f.literal(value), f.defaultGraph()))
  }
}

/**
 * Every place a location's path names (nav:Path), as paths: each combination of its path
 * dimensions' values that applies, and each with its children left out (/docs/ as well as
 * /docs/rules/). A dimension's values are the c:when of the cases of the switches that follow it,
 * else the nodes its key spells that its property's range types. What a static build renders.
 */
export function routesOf(r: Reader, loc: Location): string[] {
  const f = r.f
  const dims = ordered(loc, PATH)
  const candidates = (d: Dimension): Term[] => {
    const cases = r
      .match(null, C + 'controls', d.subject)
      .map((q) => q.subject)
      .filter((sw) => one(r, sw, C + 'property')?.value === d.property)
      .flatMap((sw) => list(r, one(r, sw, C + 'cases')))
      .flatMap((c) => {
        const v = one(r, c, C + 'when')
        return v ? [v as Term] : []
      })
    if (cases.length) return [...new Map(cases.map((v) => [v.value, v])).values()]
    // A dimension of terms (nav:showsTerms): the vocabulary's classes and properties a prefixed name spells.
    if (d.terms) {
      const kinds = new Set([NS.owl + 'Class', NS.rdfs + 'Class', NS.rdf + 'Property', NS.owl + 'ObjectProperty', NS.owl + 'DatatypeProperty', NS.owl + 'AnnotationProperty'])
      const terms = new Map<string, Term>()
      for (const q of r.match(null, RDF_TYPE, null)) if (q.subject.termType === 'NamedNode' && kinds.has(q.object.value)) terms.set(q.subject.value, q.subject)
      return [...terms.values()].filter((t) => /^[A-Za-z][\w-]*:[\w-]+$/.test(spell(r, d, t)))
    }
    const range = one(r, f.namedNode(d.property), RDFS_RANGE)
    return r
      .match(null, d.keyProperty, null)
      .map((q) => q.subject)
      .filter((s) => !range || r.match(s, RDF_TYPE, range).length > 0)
  }
  const out = new Set<string>()
  const walk = (i: number, values: Values) => {
    if (i === dims.length) return void out.add(spellAddress(r, loc, values).path)
    const d = dims[i]!
    if (!inScope(r, loc, d, values)) return walk(i + 1, values)
    // A child dimension may be left out: its parent's page shows its default.
    if (d.parent) walk(i + 1, values)
    for (const v of candidates(d)) walk(i + 1, new Map([...values, [d.iri, v]]))
  }
  walk(0, new Map())
  return [...out].sort()
}

/** Whether a resource is an instance of the range of a dimension's property: a value it can hold. */
function isValueOf(r: Reader, d: Dimension, t: Term): boolean {
  const range = one(r, r.f.namedNode(d.property), RDFS_RANGE)
  return !!range && range.termType === 'NamedNode' && r.match(t, RDF_TYPE, range).length > 0
}

/**
 * Whether a resource is a term of a vocabulary: used as a class or as a property, or named in the
 * namespace of an owl:Ontology the graph has (a framework class, a reaction it declares).
 */
function isTerm(r: Reader, t: Term): boolean {
  if (r.match(null, RDF_TYPE, t).length || r.match(null, t.value, null).length) return true
  const ns = t.value.slice(0, Math.max(t.value.lastIndexOf('#'), t.value.lastIndexOf('/')) + 1)
  return [ns, ns.slice(0, -1)].some((o) => r.match(r.f.namedNode(o), RDF_TYPE, r.f.namedNode(NS.owl + 'Ontology')).length > 0)
}

/** The change that makes the graph say what `address` says (a target absent from it is cleared). */
export function followDelta(r: Reader, loc: Location, address: string): Delta {
  const f = r.f
  const read = readAddress(r, loc, address)
  const delta: Delta = { add: [], remove: [] }
  for (const d of loc.dimensions) {
    if (!d.carriers.some((c) => URL_CARRIERS.has(c))) continue
    const next = read.get(d.iri)
    const now = r.match(d.subject, d.property, null)
    if (next ? now.length === 1 && same(now[0]!.object, next) : !d.target) continue
    delta.remove.push(...now)
    if (next) delta.add.push(f.quad(d.subject, f.namedNode(d.property), next as Quad['object']))
  }
  // A target in a tab not selected, an item not expanded, a window not open: they are opened too.
  const target = loc.dimensions.find((d) => d.target && read.has(d.iri))
  if (target) {
    const open = opening(r, loc, read.get(target.iri)!)
    delta.remove.push(...open.remove)
    delta.add.push(...open.add)
  }
  return delta
}

/**
 * What reading an address into the graph changes, as the client does before its first projection
 * (Navigation.restore) and a warm server runtime does to render a request's address: each
 * dimension the address spells gets its value, unless a carrier before the URL's (storage) has
 * restored one (`restored`); one it does not spell keeps the graph's. What shows the target (a
 * tab, an expanded item) is opened. `target`: the resource the address names, to reveal.
 */
export function addressDelta(r: Reader, loc: Location, address: string, restored: (dimension: string) => boolean = () => false): { delta: Delta; changed: number; target?: Term } {
  const read = readAddress(r, loc, address)
  const f = r.f
  const delta: Delta = { add: [], remove: [] }
  let changed = 0
  for (const d of loc.dimensions) {
    const next = read.get(d.iri)
    // The first carrier that has a value wins; none: the graph's own value (the default).
    const winner = d.carriers.find((c) => (URL_CARRIERS.has(c) ? !!next : restored(d.iri)))
    if (!winner || !URL_CARRIERS.has(winner)) continue // storage's value is in the graph already
    const now = r.match(d.subject, d.property, null)
    if (now.length === 1 && same(now[0]!.object, next)) continue
    delta.remove.push(...now)
    delta.add.push(f.quad(d.subject, f.namedNode(d.property), next as Quad['object']))
    changed++
  }
  const dimension = loc.dimensions.find((d) => d.target)
  const target = dimension && read.get(dimension.iri)
  if (!target) return { delta, changed }
  // Opened as the graph is once the dimensions have their values.
  const open = opening(overlay(r, delta), loc, target)
  return { delta: compose(delta, open), changed, target }
}

/** A reader of what `r` reads with `delta` applied. */
export function overlay(r: Reader, delta: Delta): Reader {
  const key = (q: Quad) => `${q.subject.value} ${q.predicate.value} ${q.object.termType}:${q.object.value}`
  const removed = new Set(delta.remove.map(key))
  const fits = (q: Quad, s: Term | null, p: string | null, o: Term | null) => (!s || q.subject.equals(s)) && (!p || q.predicate.value === p) && (!o || q.object.equals(o))
  return {
    f: r.f,
    match: (s, p, o) => [...r.match(s, p, o).filter((q) => !removed.has(key(q))), ...delta.add.filter((q) => fits(q, s, p, o))],
  }
}

/** `a` then `b`, as one change. */
export function compose(a: Delta, b: Delta): Delta {
  const key = (q: Quad) => `${q.subject.value} ${q.predicate.value} ${q.object.termType}:${q.object.value}`
  const bRemoved = new Set(b.remove.map(key))
  const aAdded = new Set(a.add.map(key))
  return {
    remove: [...a.remove, ...b.remove.filter((q) => !aAdded.has(key(q)))],
    add: [...a.add.filter((q) => !bRemoved.has(key(q))), ...b.add],
  }
}

const storeReader = (store: GraphStore): Reader => ({ f: store.factory, match: (s, p, o) => store.match(s, p ? store.factory.namedNode(p) : null, o, store.factory.defaultGraph()) })
const ruleReader = (ctx: RuleContext): Reader => ({ f: ctx.f, match: (s, p, o) => ctx.match(s, p, o) })

// --- the host effect -----------------------------------------------------------------------------

/** What a change of a dimension does to where the page is scrolled (nav:scroll, else by what spells it). */
function startsAtTop(scroll: string | undefined, types: string[], carriers: string[]): boolean {
  if (types.includes(NAV + 'TargetDimension')) return false
  return scroll ? scroll === NAV + 'StartsAtTop' : carriers.includes(PATH) || carriers.includes(NAV + 'Fragment')
}

/** The parts of window.location the effect reads. */
export interface UrlLike {
  readonly pathname: string
  readonly search: string
  readonly hash: string
}
export interface HistoryLike {
  /** The current entry's state (where it was scrolled, see Navigation.remember). */
  readonly state?: unknown
  pushState(data: unknown, unused: string, url: string): void
  replaceState(data: unknown, unused: string, url: string): void
}

export interface NavigationOptions {
  /** Serve the location that belongs to this root (nav:root); default: the first declared. */
  root?: string
  location?: UrlLike
  history?: HistoryLike
  /** Where popstate and hashchange are heard (default: the window). */
  events?: EventTarget
  /** Where clicks on links to the location's paths are taken over (default: the document). */
  links?: EventTarget
  /** The persistence effect, which restores dimensions carried by storage scopes (restore it first). */
  persistence?: { restored(policy: string): boolean }
  /**
   * Where the locations are declared (nav:Location, its root, base, paths and dimensions): the
   * trusted graphs when the page renders authored content (mount's `trusted`), so an author cannot
   * add a location or reshape one; the store otherwise.
   */
  trusted?: GraphStore
  /** Bring a target's rendered root into view; false while it is not rendered yet (see rendererReveal). */
  reveal?: (iri: string, opts: { smooth: boolean }) => boolean
  /** The page's scroll position: a step to another place starts at the top, a step back in history where it was (see windowScroll). */
  scroll?: ScrollLike
  /** When to retry a reveal, or going back to where a page was (default: the next animation frame). */
  frame?: (run: () => void) => void
  /** When to write the URL after a change (default: a microtask, so one interaction is one step). */
  schedule?: (run: () => void) => void
}

/** Where a page is scrolled. */
export interface ScrollOffset {
  x: number
  y: number
}
/** The page's scroll position, as the navigation effect moves and remembers it. */
export interface ScrollLike {
  offset(): ScrollOffset
  /** Go there at once; false while the page is too short to get there. */
  to(at: ScrollOffset): boolean
  /** Hear that scrolling has settled, or that the page is being left. */
  settled(run: () => void): () => void
}

/** The window's scroll position. A settled scroll is heard once it has been still for a moment. */
export function windowScroll(win: Window, still = 100): ScrollLike {
  const offset = () => ({ x: win.scrollX, y: win.scrollY })
  return {
    offset,
    to(at) {
      win.scrollTo?.({ left: at.x, top: at.y, behavior: 'instant' })
      const now = offset()
      return Math.abs(now.x - at.x) <= 1 && Math.abs(now.y - at.y) <= 1
    },
    settled(run) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const scrolled = () => {
        clearTimeout(timer)
        timer = setTimeout(run, still)
      }
      win.addEventListener('scroll', scrolled, { passive: true })
      win.addEventListener('pagehide', run)
      return () => {
        clearTimeout(timer)
        win.removeEventListener('scroll', scrolled)
        win.removeEventListener('pagehide', run)
      }
    },
  }
}

/** The offset a history entry's state remembers. */
function rememberedOffset(state: unknown): ScrollOffset | undefined {
  const at = (state as { semScroll?: Partial<ScrollOffset> } | null | undefined)?.semScroll
  return typeof at?.x === 'number' && typeof at.y === 'number' ? { x: at.x, y: at.y } : undefined
}

/** The navigation effect for one location of one store. */
export class Navigation {
  private runtime?: Runtime
  private bus?: EventBus
  private onNavigate?: () => void
  private pending = false
  private written?: Values
  private revealing?: string
  private revealer?: NavigationOptions['reveal']
  private scroll?: ScrollLike
  /** Going back to a remembered offset, on a page still too short for it. */
  private returning?: ScrollOffset
  /** Where the page was when the change being written began. */
  private leaving?: ScrollOffset
  private model?: Location | null
  private readonly r: Reader
  /** Where the location is read (opts.trusted, else the store). */
  private readonly declarations: Reader

  constructor(
    readonly store: GraphStore,
    readonly opts: NavigationOptions = {},
  ) {
    this.r = storeReader(store)
    this.declarations = opts.trusted ? storeReader(opts.trusted) : this.r
  }

  /** The location this effect serves (re-read when navigation declarations change). */
  location(): Location | undefined {
    if (this.model === undefined) {
      const all = readLocations(this.declarations)
      this.model = (this.opts.root ? all.find((l) => l.root === this.opts.root) : all[0]) ?? null
    }
    return this.model ?? undefined
  }

  private get url(): UrlLike {
    return this.opts.location ?? globalThis.location
  }
  private get history(): HistoryLike {
    return this.opts.history ?? globalThis.history
  }
  /** The URL as the location reads it: its query and fragment, after the path when it has one. */
  private address() {
    return (this.location()?.paths ? this.url.pathname.replace(/\/index\.html?$/, '/') : '') + this.url.search + this.url.hash
  }

  /**
   * Read the URL into the graph. Call before projecting (after the persistence effect's
   * restore), so the first render is already where the URL says. Per dimension, the carrier
   * with the best nav:rank that has a value wins; storage carriers have been read by the
   * persistence effect, so a storage value that outranks the URL is kept.
   */
  async restore(): Promise<number> {
    const loc = this.location()
    if (!loc) return 0
    const { delta, changed, target } = addressDelta(this.r, loc, this.address(), (d) => !!this.opts.persistence?.restored(d))
    if (target) this.revealing = target.value
    const f = this.store.factory
    for (const q of delta.remove) this.store.delete(q)
    for (const q of delta.add) this.store.add(f.quad(q.subject, q.predicate, q.object, f.defaultGraph()))
    return changed
  }

  /** Follow input changes and the URL from now on. With a bus, URL changes are recorded as nav:Navigate events. */
  attach(runtime: Runtime, opts: { bus?: EventBus; onNavigate?: () => void; reveal?: NavigationOptions['reveal']; scroll?: ScrollLike; links?: EventTarget } = {}): () => void {
    this.runtime = runtime
    this.bus = opts.bus
    this.onNavigate = opts.onNavigate
    this.revealer = opts.reveal ?? this.opts.reveal
    this.scroll = opts.scroll ?? this.opts.scroll
    this.write(false)
    // A reload comes back to where the entry was (the browser tries too, on the page before it is taken over).
    const remembered = this.remembered()
    if (remembered) this.returnTo(remembered)
    else if (this.revealing) this.reveal(this.revealing)
    const stop = runtime.onInput((graph, delta) => this.changed(graph, delta))
    const stopScroll = this.scroll?.settled(() => this.remember())
    const events = this.opts.events ?? (globalThis as unknown as EventTarget)
    const follow = () => this.follow(undefined, true)
    events.addEventListener?.('popstate', follow)
    events.addEventListener?.('hashchange', follow)
    // A location with paths takes over the links that go to its own paths: a step, not a page load.
    const links = opts.links ?? this.opts.links ?? (globalThis as { document?: EventTarget }).document
    const click = (e: Event) => this.click(e as MouseEvent)
    links?.addEventListener?.('click', click)
    // A chooser's option submits to its address when there is no script (c:SegmentedDestination);
    // with one, the click's reaction has set the value already: the page stays.
    const submit = (e: Event) => {
      const by = (e as SubmitEvent).submitter
      const action = by?.getAttribute?.('formaction')
      const loc = this.location()
      if (loc?.paths && action?.startsWith(loc.base)) e.preventDefault()
    }
    links?.addEventListener?.('submit', submit)
    return () => {
      stop()
      stopScroll?.()
      links?.removeEventListener?.('click', click)
      links?.removeEventListener?.('submit', submit)
      events.removeEventListener?.('popstate', follow)
      events.removeEventListener?.('hashchange', follow)
    }
  }

  private changed(graph: string | undefined, delta: Delta) {
    if (graph !== undefined) return
    // Requests to go somewhere (nav:goTo), performed once this change is settled.
    const goes = delta.add.filter((q) => q.predicate.value === GO_TO)
    if (goes.length) {
      const first = !this.going.length
      this.going.push(...goes)
      if (first) (this.opts.schedule ?? queueMicrotask)(() => this.go())
    }
    const loc = this.location()
    let touched = false
    for (const q of [...delta.add, ...delta.remove]) {
      if (q.predicate.value === GO_TO) continue
      if (q.predicate.value.startsWith(NAV)) this.model = undefined
      if (this.model === undefined || loc?.dimensions.some((d) => d.property === q.predicate.value && d.subject.equals(q.subject))) touched = true
    }
    if (!touched || this.pending) return
    this.pending = true
    // Where the page is now: rendering what changed may cut it short before the step is written.
    this.leaving = this.scroll?.offset()
    ;(this.opts.schedule ?? queueMicrotask)(() => this.pending && this.flush())
  }

  /** A followed link to one of the location's paths: pushed and followed here instead of loaded. */
  private click(e: MouseEvent) {
    const loc = this.location()
    if (!loc?.paths || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || (a.target && a.target !== '_self') || !pageLink(a)) return
    const href = a.getAttribute('href')!
    if (!href.startsWith('/') || href.startsWith('//')) return
    const path = href.split(/[?#]/)[0]!
    if (path !== loc.base.slice(0, -1) && !path.startsWith(loc.base)) return
    if (namesFile(path)) return
    e.preventDefault()
    const next = path + (href.includes('?') ? '?' + href.split('?')[1]!.split('#')[0] : this.url.search) + (href.includes('#') ? href.slice(href.indexOf('#')) : '')
    if (next !== this.url.pathname + this.url.search + this.url.hash) this.step(next)
    this.follow()
  }

  /** Requests to go somewhere (nav:goTo) not performed yet. */
  private going: Quad[] = []

  /**
   * Perform the nav:goTo requests: they are taken out of the graph, and the last one is gone to
   * as a followed link to its resource is: a step in the history, then followed (a nav:Navigate
   * event, the resource brought into view). A resource no location shows goes nowhere.
   */
  private go() {
    const requests = this.going.splice(0)
    const runtime = this.runtime
    if (!runtime || !requests.length) return
    const f = this.store.factory
    const stated = requests.filter((q) => this.store.match(q.subject, q.predicate, q.object, f.defaultGraph()).length)
    if (stated.length) runtime.apply({ add: [], remove: stated })
    const address = addressOf(this.r, requests.at(-1)!.object)
    if (address === undefined) return
    // Anything the change wrote is spelled first, so the step goes from where it left us.
    if (this.pending) this.flush()
    const hash = address.indexOf('#')
    const path = hash > 0 ? address.slice(0, hash) : address.startsWith('#') ? this.url.pathname : address
    const href = path + this.url.search + (hash >= 0 ? address.slice(hash) : '')
    if (href === this.url.pathname + this.url.search + this.url.hash) this.inPlace(href)
    else this.step(href)
    this.follow()
  }

  /** Write the graph's location to the URL now (if it changed). */
  flush(): void {
    this.pending = false
    if (this.write(true) && !this.target()) this.toTop()
  }

  /** A new history entry; the one being left remembers where it was. */
  private step(href: string) {
    this.remember(this.leaving)
    this.history.pushState(null, '', href)
  }

  /** The address changes in place; the entry keeps what it remembers. */
  private inPlace(href: string) {
    this.history.replaceState(this.history.state ?? null, '', href)
  }

  /** The current entry remembers where the page is scrolled, for Back, Forward and a reload. */
  private remember(at = this.scroll?.offset()) {
    if (!at || this.returning) return
    const was = this.remembered()
    if (was?.x === at.x && was.y === at.y) return
    const state = this.history.state
    this.history.replaceState({ ...(typeof state === 'object' ? state : null), semScroll: at }, '', this.url.pathname + this.url.search + this.url.hash)
  }

  private remembered() {
    return this.scroll && rememberedOffset(this.history.state)
  }

  /** Another place: its top. */
  private toTop() {
    this.returning = this.revealing = undefined
    this.scroll?.to({ x: 0, y: 0 })
  }

  /** Where the entry was, once the page is long enough to get there (it may still be rendering). */
  private returnTo(at: ScrollOffset, tries = 120) {
    const scroll = this.scroll
    if (!scroll) return
    this.returning = at
    this.revealing = undefined
    const attempt = (left: number) => {
      if (this.returning !== at) return
      if (scroll.to(at) || left <= 0) return void (this.returning = undefined)
      this.nextFrame(() => attempt(left - 1))
    }
    attempt(tries)
  }

  /** The target the location has now, if any. */
  private target(): Term | undefined {
    const loc = this.location()
    const target = loc?.dimensions.find((d) => d.target)
    return target && currentValues(this.r, loc!).get(target.iri)
  }

  private nextFrame(run: () => void) {
    ;(this.opts.frame ?? ((next) => (globalThis.requestAnimationFrame ?? ((cb: () => void) => setTimeout(cb, 16)))(next)))(run)
  }

  /** The URL as the graph would spell it now. */
  href(): string | undefined {
    const loc = this.location()
    if (!loc) return undefined
    const { path, fragment, query } = spellAddress(this.r, loc, currentValues(this.r, loc))
    const params = new URLSearchParams(this.url.search)
    for (const [k, v] of query) v === undefined ? params.delete(k) : params.set(k, v)
    const search = params.toString()
    return (loc.paths ? path : this.url.pathname) + (search ? '?' + search : '') + fragment
  }

  /**
   * The path the location would have were `property` of `subject` `value` (a choice not made yet: a
   * page anticipation prepares, whose graphs come ahead of it), or undefined where it has no paths.
   */
  pathWith(subject: string, property: string, value: Term): string | undefined {
    const loc = this.location()
    if (!loc?.paths) return undefined
    const f = this.store.factory
    const set = f.quad(f.namedNode(subject), f.namedNode(property), value as Quad['object'])
    const r: Reader = { f: this.r.f, match: (s, p, o) => (s?.value === subject && p === property && !o ? [set] : this.r.match(s, p, o)) }
    return spellAddress(r, loc, currentValues(r, loc)).path
  }

  /**
   * The address a page rendered in place is rendered after (nav:rendersInPlace: /reference/ for
   * /reference/c:Window/), as the build groups them, or undefined where it is not in place.
   */
  inPlaceOf(path: string): string | undefined {
    const loc = this.location()
    return loc?.paths ? inPlaceKey(this.r, loc, path) : undefined
  }

  /** Spell the graph's location in the URL. Whether it is at another place than it was (nav:scroll). */
  private write(asStep: boolean): boolean {
    const loc = this.location()
    const runtime = this.runtime
    if (!loc || !runtime) return false
    const values = currentValues(this.r, loc)
    // A target applies while the location shows it; moving elsewhere leaves it.
    const stale = loc.dimensions.filter((d) => d.target && values.has(d.iri) && !inScope(this.r, loc, d, values))
    if (stale.length) {
      const f = this.store.factory
      this.pending = true // the removal is part of this step
      runtime.apply({ add: [], remove: stale.flatMap((d) => this.store.match(d.subject, f.namedNode(d.property), null, f.defaultGraph())) })
      for (const d of stale) values.delete(d.iri)
      this.pending = false
    }
    const next = this.href()!
    const previous = this.written
    this.written = values
    const moved = !!previous && loc.dimensions.some((d) => d.startsAtTop && !same(previous.get(d.iri), values.get(d.iri)) && inScope(this.r, loc, d, values))
    if (next === this.url.pathname + this.url.search + this.url.hash) {
      this.leaving = undefined
      this.report(loc)
      return moved
    }
    const urlDims = loc.dimensions.filter((d) => d.carriers.some((c) => URL_CARRIERS.has(c)))
    const step = asStep && !!previous && urlDims.some((d) => d.makesHistory && !same(previous.get(d.iri), values.get(d.iri)))
    if (step) this.step(next)
    else this.inPlace(next)
    this.leaving = undefined
    this.report(loc)
    return moved
  }

  /**
   * For inspection, in the navigation graph: the address the URL carriers spell, and per
   * dimension its value, whether it applies and how the address spells it. The location's
   * nav:revision counts the reports, so a view of them can follow the location alone.
   */
  private report(loc: Location) {
    const runtime = this.runtime
    if (!runtime) return
    const f = this.store.factory
    const g = f.namedNode(NAV_GRAPH)
    const nn = (x: string) => f.namedNode(x)
    const s = nn(loc.iri)
    const values = currentValues(this.r, loc)
    const add: Quad[] = [f.quad(s, nn(NAV + 'address'), f.literal(this.address() || '#'))]
    for (const d of loc.dimensions) {
      const v = values.get(d.iri)
      const applies = !!v && inScope(this.r, loc, d, values)
      add.push(f.quad(nn(d.iri), nn(NAV + 'applies'), f.literal(String(applies), nn(XSD_BOOLEAN))))
      if (v) add.push(f.quad(nn(d.iri), nn(NAV + 'value'), v as Quad['object']))
      if (applies) add.push(f.quad(nn(d.iri), nn(NAV + 'spelled'), f.literal(spell(this.r, d, v!))))
    }
    const reported = (q: Quad) => q.predicate.value !== NAV + 'revision'
    const old = [s, ...loc.dimensions.map((d) => nn(d.iri))].flatMap((x) => this.store.match(x, null, null, g)).filter(reported)
    const key = (q: Quad) => q.subject.value + ' ' + q.predicate.value + ' ' + q.object.termType + q.object.value
    const before = new Set(old.map(key))
    if (old.length === add.length && add.every((q) => before.has(key(q)))) return
    const revision = this.store.match(s, nn(NAV + 'revision'), null, g)
    const n = Number(revision[0]?.object.value ?? 0) + 1
    runtime.write(NAV_GRAPH, { remove: [...old, ...revision], add: [...add, f.quad(s, nn(NAV + 'revision'), f.literal(String(n), nn(XSD_INTEGER)))] })
  }

  /**
   * The URL changed outside the graph (Back, Forward, a typed or followed link): write what it
   * says into the graph (a nav:Navigate event when there is a bus), then spell it back in place.
   * The page lands as a browser's would: where the entry was when it remembers that (Back,
   * Forward: `traversal`, when the entry may remember); else at the target; else, at another
   * place, at its top.
   */
  follow(address = this.address(), traversal = false): void {
    const loc = this.location()
    const runtime = this.runtime
    if (!loc || !runtime) return
    if (this.bus) this.bus.emit(NAV + 'Navigate', loc.iri, { value: address })
    else runtime.apply(followDelta(this.r, loc, address))
    this.pending = false
    const moved = this.write(false)
    this.onNavigate?.()
    const remembered = traversal ? this.remembered() : undefined
    const now = this.target()
    if (remembered) this.returnTo(remembered)
    else if (now) this.reveal(now.value)
    else if (moved) this.toTop()
  }

  /** Bring a target into view once it is rendered (it may be parked until its page shows). */
  private reveal(iri: string, tries = 120) {
    this.revealing = iri
    const reveal = this.revealer
    if (!reveal) return
    const attempt = (left: number) => {
      if (this.revealing !== iri) return
      if (reveal(iri, { smooth: this.smooth() })) return void (this.revealing = undefined)
      if (left > 0) this.nextFrame(() => attempt(left - 1))
    }
    attempt(tries)
  }

  /** Smooth unless the location's root asks for less motion (mot:preference), or follows the system and it does. */
  private smooth(): boolean {
    const root = this.location()?.root
    const f = this.store.factory
    const pref = root && this.store.match(f.namedNode(root), f.namedNode(NS.mot + 'preference'), null)[0]?.object
    return !motionCalmed(pref ? this.store.match(pref as NamedNode, f.namedNode(SEM.slug), null)[0]?.object.value : undefined)
  }
}

/** Reveal in a renderer's DOM: scroll the target's rendered root into view, and focus it if it can be. */
export function rendererReveal(renderer: { nodeOf(key: string): Node | undefined }): NonNullable<NavigationOptions['reveal']> {
  return (iri, { smooth }) => {
    const el = renderer.nodeOf(iri + '/~root') as HTMLElement | undefined
    if (!el?.isConnected || el.closest('[hidden]')) return false
    // Centered when it fits (a sticky app bar would cover its start), else from its start.
    const fits = el.getBoundingClientRect?.().height < (el.ownerDocument.defaultView?.innerHeight ?? 0) * 0.8
    el.scrollIntoView?.({ behavior: smooth ? 'smooth' : 'auto', block: fits ? 'center' : 'start' })
    if (el.matches('a[href], button, input, select, textarea, [tabindex]')) el.focus({ preventScroll: true })
    return true
  }
}

// --- rules and reactions -------------------------------------------------------------------------

/** c:LinkDestination: a link to a resource (c:to) gets the address of the location that shows it. */
const linkDestination: FnRule = (ctx, focus) => {
  const to = ctx.object(focus, C + 'to')
  if (to?.termType !== 'NamedNode') return []
  const keeps = new Set<string>()
  const href = addressOf(ruleReader(ctx), to, keeps)
  if (href === undefined) return []
  const o = ctx.out(focus).t(focus, NAV + 'href', href)
  for (const d of keeps) o.t(focus, NAV + 'keeps', ctx.nn(d))
  return o.quads
}

/**
 * c:LinkCurrent: the links that go to the address the location shows now (its fragment, as links
 * spell it) are nav:current. Found by their address, so a step costs the links it changes.
 */
const linkCurrent: FnRule = (ctx, focus) => {
  const address = ctx.object(focus, NAV + 'address')?.value
  if (address === undefined) return []
  const fragment = currentLink(address)
  const r = ruleReader(ctx)
  const links = [
    ...ctx.match(null, NAV + 'href', ctx.f.literal(fragment)).map((q) => q.subject),
    ...ctx.match(null, C + 'href', ctx.f.literal(fragment)).map((q) => q.subject).filter((s) => !ctx.object(s, NAV + 'href')),
  ].filter((s) => isA(r, s, C + 'Link'))
  const o = ctx.out(focus)
  const yes = ctx.f.literal('true', ctx.nn(XSD_BOOLEAN))
  for (const link of new Set(links)) o.t(link, NAV + 'current', yes)
  return o.quads
}

/**
 * c:SegmentedDestination: each option of a chooser of a path dimension submits to the address it
 * sets (formaction), where we are kept for the rest (as the SPARQL rule: one level of nav:parent).
 */
const segmentedDestination: FnRule = (ctx, focus) => {
  const target = ctx.object(focus, C + 'controls')
  const property = ctx.object(focus, C + 'property')?.value
  if (!target || !property) return []
  const r = ruleReader(ctx)
  for (const loc of readLocations(r)) {
    const d = loc.dimensions.find((x) => !x.target && x.spelledIn === PATH && same(x.subject, target) && x.property === property)
    if (!d) continue
    const o = ctx.out(focus)
    const current = currentValues(r, loc)
    for (const q of ctx.match(null, C + 'selects', null)) {
      if (q.subject.termType !== 'NamedNode' || !q.subject.value.startsWith(focus.value + '/~opt-')) continue
      const values: Values = new Map([...current, [d.iri, q.object]])
      const parts = ordered(loc, PATH)
        .filter((x) => {
          const v = values.get(x.iri)
          if (!v || same(x.implicit, v)) return false
          if (!x.parent) return true
          return x.when.some((w) => same(w, values.get(x.parent!)))
        })
        .map((x) => segment(x === d ? optionKey(r, d, q.object) : spell(r, x, values.get(x.iri)!)) + '/')
      o.attr(q.subject as NamedNode, 'formaction', loc.base + parts.join(''))
    }
    return o.quads
  }
  return []
}

/** An option of a chooser, spelled by its key (nav:keyProperty, else sem:slug, else as it is). */
function optionKey(r: Reader, d: Dimension, v: Term): string {
  if (v.termType === 'Literal') return v.value
  const key = [one(r, v, d.keyProperty), one(r, v, SEM.slug)].find((k) => k?.termType === 'Literal')
  return key?.value ?? v.value
}

/** nav:LocationSpelling: each path dimension's current value as the path spells it (nav:currentPart). */
const locationSpelling: FnRule = (ctx, focus) => {
  const r = ruleReader(ctx)
  const loc = readLocations(r).find((l) => l.iri === focus.value)
  if (!loc) return []
  const o = ctx.out(focus)
  const values = currentValues(r, loc)
  for (const d of loc.dimensions) {
    const v = values.get(d.iri)
    if (d.target || d.spelledIn !== PATH || !v || same(d.implicit, v)) continue
    o.t(ctx.nn(d.iri), NAV + 'currentPart', segment(spell(r, d, v)))
  }
  return o.quads
}

/** The link address of a reported address: a path and its fragment (no query), else the fragment, else '#'. */
/**
 * Whether a link may be a page of the app: not one to save (download) nor one whose stated type is
 * not HTML (a feed, a file). Anything else is decided by its path.
 */
function pageLink(a: Element): boolean {
  if (a.hasAttribute('download')) return false
  const type = a.getAttribute('type')?.split(';')[0]!.trim().toLowerCase()
  return !type || type === 'text/html' || type === 'application/xhtml+xml'
}

/**
 * Whether a path names a file (its last segment has an extension: /changes.atom, /llms.txt) rather
 * than a page. The addresses a location spells end with '/'; an HTML document (index.html) is a page.
 */
export function namesFile(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1)
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(last)?.[1]?.toLowerCase()
  return ext !== undefined && ext !== 'html' && ext !== 'htm'
}

function currentLink(address: string): string {
  const bare = address.replace(/\?[^#]*/, '')
  return bare.startsWith('/') ? bare : bare.includes('#') ? bare.slice(bare.indexOf('#')) : '#'
}

/** nav:Follow: what the URL in the event says, written into the graph. */
const follow: ReactionFn = (ctx) => {
  const r = storeReader(ctx.runtime.store)
  const loc = readLocations(r).find((l) => l.iri === ctx.target.value)
  const address = ctx.object(ctx.event, NS.beh + 'value')?.value
  return loc && address !== undefined ? followDelta(r, loc, address) : { add: [], remove: [] }
}

/**
 * nav:Containment: each link of this containment property, from a container to what it holds
 * (directly or through an RDF list), as an edge of its own (for the destinations' SPARQL).
 */
const containment: FnRule = (ctx, focus) => {
  const o = ctx.out(focus)
  const edge = (parent: Term, child: Term) => {
    const e = o.node('up-' + md5(parent.value + ' ' + child.value))
    o.t(e, NAV + 'from', child).t(e, NAV + 'to', parent)
  }
  for (const q of ctx.match(null, focus, null)) {
    if (q.subject.termType !== 'NamedNode') continue
    if (q.object.termType === 'NamedNode') edge(q.subject, q.object)
    else for (const member of list(ruleReader(ctx), q.object)) if (member.termType === 'NamedNode') edge(q.subject, member)
  }
  return o.quads
}

export const navigationFunctions: Record<string, FnRule> = { 'navigation:location-spelling': locationSpelling, 'navigation:segmented-destination': segmentedDestination, 'navigation:link-destination': linkDestination, 'navigation:link-current': linkCurrent, 'navigation:containment': containment }
export const locationReactions: Record<string, ReactionFn> = { 'navigation:follow': follow }

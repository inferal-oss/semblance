// Owned data out of memory (docs/RETENTION.md §9): a collection declared ret:Fragmented keeps its members in
// a graph of their own, a fragment at a time: a run of members in the collection's order, each with its
// closure (the member, what is minted under it, the blank nodes they reach, and its tree:member triple).
//
// Fragments are the collection's persistence: each is written to storage (one Jelly stream, its changes as
// chunks, its node and its members' entries in one transaction) soon after it changes, and leaves memory
// only once its stored copy is current. A fragment comes back when a reader needs it: a window over the
// collection (ret:Window), the target of a shown member's ret:follows link, a whole reader while it is
// evaluated (readers.ts), a write to one of its members (held until it is in). What no reader needs leaves,
// least recently needed first, beyond the budget's ret:keepOwned and in pressure step 3 (relieve).
//
// Each fragment's node stays in memory, in urn:semblance:retention: its range, count, whether it is in
// memory or lost, and its summary's figures, so a total over the collection never reads its members.
import type { NamedNode, Quad, Term } from '@rdfjs/types'
import { DataFactory } from 'n3'
import { NS, RDF_TYPE, RETENTION_GRAPH, XSD_BOOLEAN, XSD_INTEGER } from '../ns.ts'
import type { Backend, BatchOp } from '../persistence.ts'
import { prefixesFor } from '../prefixes.ts'
import type { Delta } from '../rdf.ts'
import type { Runtime } from '../runtime.ts'
import { decodeChange, decodeTriples, encodeChange, encodeTriples } from './chunk.ts'
import { classify, type Readable, type ReaderKind } from './readers.ts'

const RET = NS.ret
const MEMBER = NS.tree + 'member'
const SEM = NS.sem
/** A fragment's triples, when the collection says nothing (ret:fragmentTriples). */
export const FRAGMENT_TRIPLES = 2000
/** Chunks on a stored fragment before it is written whole again. */
const MAX_CHUNKS = 64
/** A window's members, when it says nothing (ret:size). */
const WINDOW_SIZE = 50
/** What the stored records' layout is (in each collection's list). */
const LAYOUT = 1

type Key = string | number

/** One fragment of a collection, in memory or not. */
interface Fragment {
  id: number
  iri: string
  /** Its first and last members' values of the collection's order, as terms (for the node) and keys. */
  first?: { key: Key; term: Term }
  last?: { key: Key; term: Term }
  count: number
  triples: number
  loaded: boolean
  lost: boolean
  /** Whether storage has a base for it. */
  stored: boolean
  chunks: number
  chunkTriples: number
  /** Changes since the last write, by triple (+1 added, -1 removed). */
  change: Map<string, { q: Quad; w: 1 | -1 }>
  /** Written whole at the next write (new, split, merged). */
  rewrite: boolean
  /** Its last write was refused: it stays in memory, and the next write tries again. */
  unsaved: boolean
  lastNeeded: number
  /** Its members, while it is in memory. */
  members: Set<string>
  /** Members whose stored entry (member → fragment) is to be written, or removed. */
  added: Set<string>
  removed: Set<string>
  /** Its summary's figures (triples on its node), as last computed. */
  figures: Quad[]
  figuresDue: boolean
  /** Its stored node record is behind (its figures changed). */
  nodeDirty: boolean
  /** What its node says in urn:semblance:retention, as last written. */
  node: Quad[]
  loading?: Promise<void>
}

interface Window {
  iri: string
  collection: Collection
  size: number
  endsAt?: string
  shows: Set<string>
  /** The fragments it needs: those its range covers, and those of its members' followed targets. */
  needs: Set<Fragment>
  loading: boolean
  missing: number
  written: Quad[]
}

interface Collection extends Readable {
  node: NamedNode
  g: NamedNode
  by?: string
  size: number
  summaries: string[]
  bestEffort: boolean
  fragments: Fragment[]
  /** For members in memory: their fragment, order key and triple count; and every subject's member. */
  fragmentOf: Map<string, Fragment>
  keyOf: Map<string, { key: Key; term: Term }>
  triplesOf: Map<string, number>
  subjectsOf: Map<string, Set<Term>>
  owner: Map<string, string>
  nextId: number
  listDirty: boolean
  /** Fragments merged away, whose stored records go at the next write. */
  dropped: number[]
  /** Writes waiting for their fragments, in order. */
  queue: Delta[]
  draining?: Promise<void>
  /** Whether its stored fragments have been read (or there are none); until then writes wait. */
  restoring?: Promise<void>
  /** Readers waiting for the whole collection (parked rules, held reactions). */
  wholeWanted: boolean
  /** The rules that read all of it (as the engines know them): while one's focus is shown, it stays in memory. */
  readers: Set<object>
  horizon: Quad[]
  /** Announcements raised this session. */
  raised: Set<string>
}

export interface FragmentsOptions {
  /** Whether the browser keeps this origin's storage (navigator.storage.persist): only then do fragments leave, unless ret:bestEffort. */
  persisted?: () => Promise<boolean>
  /** Raise an event on a node (the bus's emit): ret:Pressure (an unsaved collection), ret:Lost, ret:KeptInMemory. */
  emit?: (type: string, node: string) => void
  /** When to write what changed (after a change; default: 100 ms later). */
  schedule?: (run: () => void) => void
  /** What stored keys start with. */
  prefix?: string
  /** Where something went wrong that the page goes on without (a refused write, a fragment not read back). */
  report?: (message: string) => void
  /** The storage to use once a collection is declared (a browser's IndexedDB); none: they stay in memory. */
  storage?: () => Backend | undefined
}

/** How a host learns which rules must wait for a collection (the projections' engines). */
export interface WaitingEngine {
  wake(): void
}

const key = (q: Quad) => `${q.subject.termType[0]}${q.subject.value} ${q.predicate.value} ${q.object.termType[0]}${q.object.value}|${(q.object as { datatype?: { value: string } }).datatype?.value ?? ''}|${(q.object as { language?: string }).language ?? ''}`

function compare(a: Key, b: Key): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/** A term as stored in a node record. */
type StoredTerm = { t: 'n' | 'b'; v: string } | { t: 'l'; v: string; d?: string; l?: string }

let created: ((f: Fragments) => void) | undefined
/**
 * Hear about every Fragments made (one listener; undefined stops): test/setup.ts stops each test's
 * before releasing its stores, so no write to storage or to the retention graph outlives them.
 */
export function watchFragments(listener: ((f: Fragments) => void) | undefined): void {
  created = listener
}

export class Fragments {
  readonly collections = new Map<string, Collection>()
  private readonly byGraph = new Map<string, Collection>()
  private readonly windows = new Map<string, Window>()
  private backend?: Backend
  private persistent?: boolean
  private asked?: Promise<boolean>
  private flushQueued = false
  private flushing?: Promise<void>
  private readonly pending = new Set<Promise<unknown>>()
  private prefixes?: string
  private readonly kinds = new Map<string, Map<string, ReaderKind>>()
  private readonly partials = new Map<string, boolean>()
  /** Engines whose parked whole readers wake when a collection is in (Runtime.project registers them). */
  readonly engines = new Set<WaitingEngine>()
  private stopped = false
  private seq = 0

  constructor(
    readonly runtime: Runtime,
    readonly opts: FragmentsOptions = {},
  ) {
    created?.(this)
  }

  private get f() {
    return this.runtime.store.factory
  }

  private get prefix() {
    return this.opts.prefix ?? 'semblance:frag:'
  }

  // --- discovery ---------------------------------------------------------------------------------------

  /** Find the collections and windows the graph declares (at start, and when a declaration changes). */
  scan(): void {
    const store = this.runtime.store
    const f = this.f
    const dg = f.defaultGraph()
    const type = f.namedNode(RDF_TYPE)
    const seen = new Set<string>()
    for (const q of store.match(null, type, f.namedNode(RET + 'Fragmented'), dg)) {
      if (q.subject.termType !== 'NamedNode') continue
      seen.add(q.subject.value)
      if (!this.collections.has(q.subject.value)) this.declare(q.subject as NamedNode)
    }
    for (const c of [...this.collections.values()]) if (!seen.has(c.iri)) this.forget(c)
    const wins = new Set<string>()
    for (const q of store.match(null, type, f.namedNode(RET + 'Window'), dg)) {
      const over = store.match(q.subject, f.namedNode(RET + 'over'), null, dg)[0]?.object.value
      const c = over && this.collections.get(over)
      if (!c) continue
      wins.add(q.subject.value)
      const size = Number(store.match(q.subject, f.namedNode(RET + 'size'), null, dg)[0]?.object.value ?? WINDOW_SIZE) || WINDOW_SIZE
      const endsAtTerm = store.match(q.subject, f.namedNode(RET + 'endsAt'), null, dg)[0]?.object.value
      const endsAt = endsAtTerm === RET + 'Newest' ? undefined : endsAtTerm
      const w = this.windows.get(q.subject.value)
      if (w && w.collection === c && w.size === size && w.endsAt === endsAt) continue
      const next: Window = w && w.collection === c ? Object.assign(w, { size, endsAt }) : { iri: q.subject.value, collection: c, size, endsAt, shows: new Set(), needs: new Set(), loading: false, missing: 0, written: [] }
      this.windows.set(next.iri, next)
      this.refresh(next)
    }
    for (const [iri, w] of this.windows) if (!wins.has(iri)) this.unshow(w)
    this.runtime.router = this.collections.size ? (graph, delta) => this.route(graph, delta) : undefined
  }

  private declare(node: NamedNode) {
    const store = this.runtime.store
    const f = this.f
    const dg = f.defaultGraph()
    const one = (p: string) => store.match(node, f.namedNode(RET + p), null, dg)[0]?.object
    const graph = one('graph')?.value ?? node.value
    const summaries = store
      .match(node, f.namedNode(RET + 'summary'), null, dg)
      .map((q) => store.match(q.object as NamedNode, f.namedNode(RET + 'construct'), null, dg)[0]?.object.value)
      .filter((x): x is string => !!x)
    const c: Collection = {
      iri: node.value,
      node,
      graph,
      g: f.namedNode(graph),
      by: one('fragmentBy')?.value,
      size: Math.max(16, Number(one('fragmentTriples')?.value ?? FRAGMENT_TRIPLES) || FRAGMENT_TRIPLES),
      follows: store.match(node, f.namedNode(RET + 'follows'), null, dg).map((q) => q.object.value),
      summaries,
      bestEffort: one('bestEffort')?.value === 'true',
      fragments: [],
      fragmentOf: new Map(),
      keyOf: new Map(),
      triplesOf: new Map(),
      subjectsOf: new Map(),
      owner: new Map(),
      nextId: 1,
      listDirty: true,
      dropped: [],
      queue: [],
      wholeWanted: false,
      readers: new Set(),
      horizon: [],
      raised: new Set(),
    }
    this.collections.set(c.iri, c)
    this.byGraph.set(c.graph, c)
    this.kinds.clear()
    this.refusePolicies(c)
    // What memory already holds (the app's own Turtle, or a host's writes before this) is the collection.
    this.build(c)
    if (this.backend) this.restore(c)
    else if (this.opts.storage) {
      const b = this.opts.storage()
      if (b) void this.use(b)
    }
  }

  private forget(c: Collection) {
    this.collections.delete(c.iri)
    this.byGraph.delete(c.graph)
    this.kinds.clear()
    const out: Quad[] = [...c.horizon]
    for (const fr of c.fragments) out.push(...fr.node, ...fr.figures, ...this.holds(c, fr))
    this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, { add: [], remove: out }))
  }

  /**
   * A per:Policy whose per:construct reads a fragmented collection's graph would keep a second copy of
   * what the fragments store (§9.3): it is refused, said once.
   */
  private refusePolicies(c: Collection) {
    const store = this.runtime.store
    const f = this.f
    for (const q of store.match(null, f.namedNode(NS.per + 'construct'), null, f.defaultGraph())) {
      if (!q.object.value.includes(`<${c.graph}>`)) continue
      this.opts.report?.(`<${q.subject.value}> stores <${c.graph}>, a fragmented collection's graph: its fragments are its persistence; the policy is refused`)
      this.runtime.apply({ add: [f.quad(q.subject as NamedNode, f.namedNode(NS.per + 'enabled'), f.literal('false', f.namedNode(XSD_BOOLEAN)))], remove: store.match(q.subject, f.namedNode(NS.per + 'enabled'), null, f.defaultGraph()) })
    }
  }

  // --- storage -----------------------------------------------------------------------------------------

  /** Give the fragments storage (IndexedDB in a browser): stored collections are restored, the rest written. */
  use(backend: Backend): Promise<void> {
    if (!backend.batch || !backend.getBytes) {
      this.opts.report?.('fragmented collections need a storage that writes bytes in transactions (IndexedDB): they stay in memory')
      return Promise.resolve()
    }
    this.backend = backend
    for (const c of this.collections.values()) this.restore(c)
    return this.settled()
  }

  /** Stop: nothing more is written or read. */
  stop(): void {
    this.stopped = true
  }

  /** Stopped, or its runtime ended: what is still in flight writes nothing more to it. */
  private get gone(): boolean {
    return this.stopped || this.runtime.ended
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p)).catch(() => {})
    return p
  }

  /** Resolves once nothing is being loaded, written or waiting (tests, a host closing). */
  async settled(): Promise<void> {
    for (let i = 0; i < 100 && (this.pending.size || this.flushQueued || this.flushing); i++) {
      if (this.flushQueued && !this.flushing) await this.flush()
      await Promise.allSettled([...this.pending, this.flushing])
    }
  }

  private k(c: Collection, ...parts: (string | number)[]) {
    return `${this.prefix}${c.iri}|${parts.join('|')}`
  }

  private restore(c: Collection) {
    const b = this.backend!
    c.restoring = this.track(
      (async () => {
        const list = await b.get(this.k(c, 'list')).catch(() => undefined)
        if (this.gone || !this.collections.has(c.iri)) return
        if (!list) {
          // Nothing stored yet: what memory holds is written.
          for (const fr of c.fragments) fr.rewrite = true
          c.listDirty = true
          this.schedule()
          return
        }
        const { ids, next } = JSON.parse(list) as { ids: number[]; next: number; layout: number }
        const records = await Promise.all(ids.map((id) => b.get(this.k(c, 'n', id)).catch(() => undefined)))
        if (this.gone) return
        // Storage holds the collection: what memory held of it (an app's seed) gives way.
        this.runtime.transaction(() => {
          const out = this.runtime.store.match(null, null, null, c.g)
          for (const fr of c.fragments) this.writeNode(c, fr, { remove: [...fr.node, ...fr.figures, ...this.holds(c, fr)] })
          c.fragments = []
          c.fragmentOf.clear()
          c.keyOf.clear()
          c.triplesOf.clear()
          c.subjectsOf.clear()
          c.owner.clear()
          this.runtime.direct(() => this.runtime.write(c.graph, { add: [], remove: out }))
          c.nextId = next
          ids.forEach((id, i) => {
            const r = records[i] ? (JSON.parse(records[i]!) as StoredNode) : undefined
            const fr = this.fragment(c, id)
            fr.stored = !!r
            fr.lost = !r
            if (r) {
              fr.count = r.count
              fr.triples = r.triples
              fr.chunks = r.chunks
              fr.chunkTriples = r.chunkTriples
              fr.first = r.first && { key: r.first.k, term: this.term(r.first.t) }
              fr.last = r.last && { key: r.last.k, term: this.term(r.last.t) }
              fr.figures = r.figures.map(([p, o]) => this.f.quad(this.f.namedNode(fr.iri), this.f.namedNode(p), this.term(o) as never, this.f.namedNode(RETENTION_GRAPH)))
              this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, { add: fr.figures, remove: [] }))
            }
            c.fragments.push(fr)
            this.writeNode(c, fr)
          })
          c.listDirty = false
          c.restoring = undefined
          this.horizon(c)
          for (const w of this.windows.values()) if (w.collection === c) (w.needs.clear(), this.refresh(w))
        })
        c.restoring = undefined
        if (c.queue.length) this.drain(c)
      })()
        .catch((e) => this.opts.report?.(`reading <${c.iri}>'s fragments failed: ${(e as Error).message}`))
        .finally(() => (c.restoring = undefined)),
    )
  }

  /** Whether fragments of this collection may leave memory: persistent storage granted, or ret:bestEffort. */
  private async mayLeave(c: Collection): Promise<boolean> {
    if (!this.backend) return false
    if (c.bestEffort || !this.opts.persisted) return true
    if (this.persistent === undefined) this.persistent = await (this.asked ??= this.opts.persisted().catch(() => false))
    if (!this.persistent && !c.raised.has('kept')) {
      c.raised.add('kept')
      this.opts.emit?.(RET + 'KeptInMemory', c.iri)
    }
    return this.persistent
  }

  private schedule() {
    if (this.flushQueued || !this.backend) return
    this.flushQueued = true
    const run = () => void this.flush()
    if (this.opts.schedule) this.opts.schedule(run)
    else setTimeout(run, 100)
  }

  /** Write every fragment that changed (and their figures first). */
  async flush(): Promise<void> {
    this.flushQueued = false
    if (this.flushing) {
      await this.flushing
      return this.flush()
    }
    if (!this.backend || this.gone) return
    this.flushing = (async () => {
      for (const c of this.collections.values()) {
        if (c.restoring) await c.restoring
        if (this.gone) return
        this.figures(c)
        for (const fr of [...c.fragments]) if (fr.loaded && this.dirty(fr)) await this.write(c, fr)
        if (c.listDirty || c.dropped.length) await this.writeList(c)
        // The runtime may have ended while storage answered: nothing more is written to it.
        if (this.gone) return
        this.horizon(c)
      }
    })()
    try {
      await this.flushing
    } finally {
      this.flushing = undefined
    }
  }

  private dirty(fr: Fragment): boolean {
    return fr.rewrite || fr.nodeDirty || fr.change.size > 0 || fr.added.size > 0 || fr.removed.size > 0 || !fr.stored
  }

  private async writeList(c: Collection): Promise<boolean> {
    const ops: BatchOp[] = [{ key: this.k(c, 'list'), value: JSON.stringify({ ids: c.fragments.map((fr) => fr.id), next: c.nextId, layout: LAYOUT }) }]
    const dropped = c.dropped
    c.dropped = []
    c.listDirty = false
    for (const id of dropped) ops.push({ key: this.k(c, 'n', id), remove: true }, { key: this.k(c, 'f', id), remove: true })
    try {
      await this.backend!.batch!(ops)
      return true
    } catch (e) {
      if (this.gone) return false
      c.dropped.push(...dropped)
      c.listDirty = true
      this.refused(c, e)
      return false
    }
  }

  /** One fragment written: whole (new, split, merged, or its chunks outgrew it), or its change as a chunk. */
  private async write(c: Collection, fr: Fragment): Promise<boolean> {
    const f = this.f
    const change = fr.change
    const added = fr.added
    const removed = fr.removed
    const whole = fr.rewrite || !fr.stored || fr.chunks >= MAX_CHUNKS || fr.chunkTriples + change.size > fr.triples
    const nodeOnly = !whole && !change.size
    fr.nodeDirty = false
    fr.change = new Map()
    fr.added = new Set()
    fr.removed = new Set()
    const wasRewrite = fr.rewrite
    fr.rewrite = false
    const ops: BatchOp[] = []
    const before = { chunks: fr.chunks, chunkTriples: fr.chunkTriples }
    for (const m of removed) if (c.fragmentOf.get(m) !== fr) ops.push({ key: this.k(c, 'm', m), remove: true })
    if (whole) {
      ops.push({ key: this.k(c, 'f', fr.id), value: encodeTriples(this.closure(c, fr), f) })
      for (let i = 1; i <= fr.chunks; i++) ops.push({ key: `${this.k(c, 'f', fr.id)}#${i}`, remove: true })
      fr.chunks = 0
      fr.chunkTriples = 0
      for (const m of fr.members) ops.push({ key: this.k(c, 'm', m), value: String(fr.id) })
    } else if (!nodeOnly) {
      const add: Quad[] = []
      const remove: Quad[] = []
      for (const { q, w } of change.values()) (w > 0 ? add : remove).push(q)
      fr.chunks++
      fr.chunkTriples += change.size
      ops.push({ key: `${this.k(c, 'f', fr.id)}#${fr.chunks}`, value: encodeChange(add, remove, f) })
      for (const m of added) ops.push({ key: this.k(c, 'm', m), value: String(fr.id) })
    } else for (const m of added) ops.push({ key: this.k(c, 'm', m), value: String(fr.id) })
    ops.push({ key: this.k(c, 'n', fr.id), value: JSON.stringify(this.record(fr)) })
    if (c.listDirty) {
      ops.push({ key: this.k(c, 'list'), value: JSON.stringify({ ids: c.fragments.map((x) => x.id), next: c.nextId, layout: LAYOUT }) })
      c.listDirty = false
    }
    try {
      await this.backend!.batch!(ops)
      fr.stored = true
      if (this.gone) return true
      if (fr.unsaved) {
        fr.unsaved = false
        this.horizon(c)
      }
      return true
    } catch (e) {
      // Nothing of it was written: what changed since stays to be written, and newer changes win.
      for (const [k, v] of change) if (!fr.change.has(k)) fr.change.set(k, v)
      for (const m of added) fr.added.add(m)
      for (const m of removed) fr.removed.add(m)
      fr.rewrite ||= wasRewrite || whole
      fr.nodeDirty = true
      Object.assign(fr, before)
      c.listDirty = true
      fr.unsaved = true
      if (this.gone) return false
      this.horizon(c)
      this.refused(c, e)
      return false
    }
  }

  private refused(c: Collection, e: unknown) {
    this.opts.report?.(`storing <${c.iri}> was refused: ${(e as Error)?.message ?? e}; it stays in memory, unsaved`)
    if (!c.raised.has('unsaved')) {
      c.raised.add('unsaved')
      this.opts.emit?.(RET + 'Pressure', c.iri)
    }
  }

  private record(fr: Fragment): StoredNode {
    return {
      id: fr.id,
      count: fr.count,
      triples: fr.triples,
      chunks: fr.chunks,
      chunkTriples: fr.chunkTriples,
      first: fr.first && { k: fr.first.key, t: this.stored(fr.first.term) },
      last: fr.last && { k: fr.last.key, t: this.stored(fr.last.term) },
      figures: fr.figures.map((q) => [q.predicate.value, this.stored(q.object)]),
    }
  }

  private stored(t: Term): StoredTerm {
    if (t.termType === 'Literal') return { t: 'l', v: t.value, d: t.language ? undefined : t.datatype.value, l: t.language || undefined }
    return { t: t.termType === 'BlankNode' ? 'b' : 'n', v: t.value }
  }

  private term(t: StoredTerm): Term {
    const f = this.f
    if (t.t === 'l') return f.literal(t.v, t.l ?? f.namedNode(t.d ?? NS.xsd + 'string'))
    return t.t === 'b' ? DataFactory.blankNode(t.v) : f.namedNode(t.v)
  }

  // --- members -----------------------------------------------------------------------------------------

  /** The member a triple of the collection's graph is about, if any. */
  private memberOf(c: Collection, q: Quad): string | undefined {
    if (q.subject.value === c.iri && q.predicate.value === MEMBER) return q.object.value
    const s = q.subject.value
    const known = c.owner.get(s)
    if (known) return known
    if (q.subject.termType !== 'NamedNode' || !s.startsWith(c.iri + '/~')) return undefined
    const rest = s.slice(c.iri.length + 2)
    const i = rest.indexOf('/~')
    return i < 0 ? s : `${c.iri}/~${rest.slice(0, i)}`
  }

  /** A member's place in the collection's order (from a change's added triples, else the store). */
  private keyFor(c: Collection, m: string, add: readonly Quad[]): { key: Key; term: Term } {
    if (c.by) {
      let byMember = this.byIndex.get(add)
      if (!byMember) {
        byMember = new Map()
        for (const x of add) if (x.predicate.value === c.by) byMember.set(x.subject.value, x.object)
        this.byIndex.set(add, byMember)
      }
      const o = byMember.get(m) ?? this.runtime.store.match(this.f.namedNode(m), this.f.namedNode(c.by), null, c.g)[0]?.object
      if (o) return { key: orderKey(o), term: o }
    }
    return { key: m, term: this.f.namedNode(m) }
  }
  /** Each change's order values by member, while it is taken in (keyFor). */
  private readonly byIndex = new WeakMap<readonly Quad[], Map<string, Term>>()

  /** The fragment a key belongs in: the last whose first member is not after it, else the first. */
  private locate(c: Collection, k: Key): Fragment | undefined {
    const fs = c.fragments
    if (!fs.length) return undefined
    let lo = 0
    let hi = fs.length - 1
    let at = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const first = fs[mid]!.first
      if (!first || compare(first.key, k) <= 0) (at = mid), (lo = mid + 1)
      else hi = mid - 1
    }
    return fs[at]
  }

  private fragment(c: Collection, id: number): Fragment {
    return {
      id,
      iri: `${c.iri}/~fragment-${id}`,
      count: 0,
      triples: 0,
      loaded: false,
      lost: false,
      stored: false,
      chunks: 0,
      chunkTriples: 0,
      change: new Map(),
      rewrite: false,
      unsaved: false,
      lastNeeded: 0,
      members: new Set(),
      added: new Set(),
      removed: new Set(),
      figures: [],
      figuresDue: false,
      nodeDirty: false,
      node: [],
    }
  }

  /** What memory holds of a collection, in fragments (when it is declared). */
  private build(c: Collection) {
    const quads = this.runtime.store.match(null, null, null, c.g)
    const fr = this.fragment(c, c.nextId++)
    fr.loaded = true
    fr.rewrite = true
    c.fragments.push(fr)
    this.runtime.transaction(() => {
      this.count(c, { add: quads, remove: [] }, false)
      this.reshape(c, new Set(c.fragments))
      for (const x of c.fragments) (x.figuresDue = true), this.writeNode(c, x)
      this.horizon(c)
    })
  }

  /**
   * Take in a change to the collection's graph (as applied): members, their keys and fragments, the
   * triples each holds. `changes` records it for the next write.
   */
  private count(c: Collection, d: Delta, changes = true): Set<Fragment> {
    const touched = new Set<Fragment>()
    const ordered = [...d.add.filter((q) => q.subject.termType !== 'BlankNode'), ...d.add.filter((q) => q.subject.termType === 'BlankNode')]
    const holds: Delta = { add: [], remove: [] }
    for (const q of ordered) {
      const m = this.memberOf(c, q)
      if (!m) continue
      let fr = c.fragmentOf.get(m)
      if (!fr) {
        const k = this.keyFor(c, m, d.add)
        fr = this.locate(c, k.key)
        if (!fr || !fr.loaded) fr = this.newFragment(c, fr)
        this.join(c, fr, m, k)
        holds.add.push(this.hold(c, fr, m))
      }
      if (q.subject.value !== m && q.subject.value !== c.iri && !c.owner.has(q.subject.value)) this.own(c, m, q.subject)
      if (q.object.termType === 'BlankNode' && !c.owner.has(q.object.value)) this.own(c, m, q.object)
      if (c.by && q.subject.value === m && q.predicate.value === c.by) {
        const k = { key: orderKey(q.object), term: q.object }
        const was = c.keyOf.get(m)
        if (!was || compare(was.key, k.key) !== 0) {
          c.keyOf.set(m, k)
          this.widen(fr, k)
        }
      }
      c.triplesOf.set(m, (c.triplesOf.get(m) ?? 0) + 1)
      fr.triples++
      if (changes) this.changed(fr, q, 1)
      touched.add(fr)
    }
    for (const q of d.remove) {
      const m = this.memberOf(c, q)
      const fr = m && c.fragmentOf.get(m)
      if (!m || !fr) continue
      const n = (c.triplesOf.get(m) ?? 1) - 1
      fr.triples--
      if (changes) this.changed(fr, q, -1)
      touched.add(fr)
      if (n > 0) {
        c.triplesOf.set(m, n)
        continue
      }
      holds.remove.push(this.hold(c, fr, m))
      const k = c.keyOf.get(m)?.key
      this.part(c, fr, m)
      if (changes) fr.removed.add(m)
      if (k !== undefined && ((fr.first && compare(fr.first.key, k) === 0) || (fr.last && compare(fr.last.key, k) === 0))) this.narrow(c, fr)
    }
    if (holds.add.length || holds.remove.length) this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, holds))
    return touched
  }

  private changed(fr: Fragment, q: Quad, w: 1 | -1) {
    const k = key(q)
    const was = fr.change.get(k)
    if (was && was.w !== w) fr.change.delete(k)
    else fr.change.set(k, { q, w })
    fr.figuresDue = true
  }

  /** A new fragment in memory, after `after` (a fragment not in memory where a new member's key falls), else last. */
  private newFragment(c: Collection, after?: Fragment): Fragment {
    const fr = this.fragment(c, c.nextId++)
    fr.loaded = true
    fr.rewrite = true
    fr.lastNeeded = ++this.seq
    if (after) c.fragments.splice(c.fragments.indexOf(after) + 1, 0, fr)
    else c.fragments.push(fr)
    c.listDirty = true
    return fr
  }

  private join(c: Collection, fr: Fragment, m: string, k: { key: Key; term: Term }) {
    c.fragmentOf.set(m, fr)
    c.keyOf.set(m, k)
    c.subjectsOf.set(m, new Set([this.f.namedNode(m)]))
    c.owner.set(m, m)
    fr.members.add(m)
    fr.count++
    fr.added.add(m)
    fr.removed.delete(m)
    this.widen(fr, k)
  }

  private own(c: Collection, m: string, s: Term) {
    c.owner.set(s.value, m)
    c.subjectsOf.get(m)?.add(s)
  }

  /** A member leaves its fragment (removed, or its fragment leaves memory). */
  private part(c: Collection, fr: Fragment, m: string) {
    for (const s of c.subjectsOf.get(m) ?? []) c.owner.delete(s.value)
    c.subjectsOf.delete(m)
    c.fragmentOf.delete(m)
    c.keyOf.delete(m)
    c.triplesOf.delete(m)
    fr.members.delete(m)
    fr.count--
  }

  private widen(fr: Fragment, k: { key: Key; term: Term }) {
    if (!fr.first || compare(k.key, fr.first.key) < 0) fr.first = k
    if (!fr.last || compare(k.key, fr.last.key) > 0) fr.last = k
  }

  /** A fragment's range again from its members (after one at an end went, or members moved). */
  private narrow(c: Collection, fr: Fragment) {
    if (!fr.loaded) return
    fr.first = fr.last = undefined
    for (const m of fr.members) this.widen(fr, c.keyOf.get(m)!)
  }

  private hold(c: Collection, fr: Fragment, m: string): Quad {
    const f = this.f
    return f.quad(f.namedNode(fr.iri), f.namedNode(RET + 'holds'), f.namedNode(m), f.namedNode(RETENTION_GRAPH))
  }

  private holds(c: Collection, fr: Fragment): Quad[] {
    return [...fr.members].map((m) => this.hold(c, fr, m))
  }

  /** Split what grew past twice the size, merge what fell under half of it with a neighbour in memory. */
  private reshape(c: Collection, touched: Set<Fragment>) {
    for (const fr of touched) {
      if (!fr.loaded) continue
      if (fr.triples > 2 * c.size && fr.members.size > 1) this.split(c, fr)
      else if (c.fragments.includes(fr) && (fr.triples < c.size / 2 || !fr.members.size)) this.merge(c, fr)
    }
  }

  private split(c: Collection, fr: Fragment) {
    const sorted = [...fr.members].sort((a, b) => compare(c.keyOf.get(a)!.key, c.keyOf.get(b)!.key))
    // Into parts of about the collection's size each (a grown fragment in two, what memory held at start in many).
    const k = Math.max(2, Math.round(fr.triples / c.size))
    const target = fr.triples / k
    const parts: string[][] = [[]]
    let n = 0
    for (const m of sorted) {
      if (n >= target && parts.length < k) (parts.push([]), (n = 0))
      parts.at(-1)!.push(m)
      n += c.triplesOf.get(m) ?? 0
    }
    if (parts.length < 2) return
    const holds: Delta = { add: [], remove: [] }
    let at = c.fragments.indexOf(fr)
    for (const part of parts.slice(1)) {
      const next = this.fragment(c, c.nextId++)
      next.loaded = true
      next.rewrite = true
      next.lastNeeded = fr.lastNeeded
      c.fragments.splice(++at, 0, next)
      this.move(c, fr, next, part, holds)
    }
    fr.rewrite = true
    c.listDirty = true
    this.narrow(c, fr)
    this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, holds))
    for (const x of c.fragments.slice(c.fragments.indexOf(fr), at + 1)) this.writeNode(c, x)
  }

  private move(c: Collection, from: Fragment, to: Fragment, members: string[], holds: Delta) {
    for (const m of members) {
      const t = c.triplesOf.get(m) ?? 0
      holds.remove.push(this.hold(c, from, m))
      holds.add.push(this.hold(c, to, m))
      from.members.delete(m)
      from.count--
      from.triples -= t
      to.members.add(m)
      to.count++
      to.triples += t
      to.added.add(m)
      c.fragmentOf.set(m, to)
      this.widen(to, c.keyOf.get(m)!)
    }
    from.figuresDue = to.figuresDue = true
  }

  private merge(c: Collection, fr: Fragment) {
    if (c.fragments.length < 2) return this.narrow(c, fr)
    const i = c.fragments.indexOf(fr)
    const before = c.fragments[i - 1]
    const after = c.fragments[i + 1]
    const into = [before, after].filter((x): x is Fragment => !!x && x.loaded && !x.lost && x.triples + fr.triples <= 1.5 * c.size).sort((a, b) => a.triples - b.triples)[0]
    if (!into) return this.narrow(c, fr)
    const holds: Delta = { add: [], remove: [] }
    this.move(c, fr, into, [...fr.members], holds)
    into.rewrite = true
    c.fragments.splice(i, 1)
    if (fr.stored) c.dropped.push(fr.id)
    c.listDirty = true
    this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, holds))
    this.writeNode(c, fr, { remove: [...fr.node, ...fr.figures] })
    fr.node = []
    fr.figures = []
    this.writeNode(c, into)
  }

  // --- routing -----------------------------------------------------------------------------------------

  /**
   * A change to the input graph or to a collection's graph (Runtime.router): what is about a member of a
   * fragmented collection goes to its graph now, or waits for its fragment; the rest is returned, to be
   * applied as it was asked.
   */
  route(graph: string | undefined, delta: Delta): Delta {
    if (graph !== undefined) {
      const c = this.byGraph.get(graph)
      if (!c) return delta
      this.submit(c, delta)
      return { add: [], remove: [] }
    }
    let routed: Map<Collection, Delta> | undefined
    const rest: Delta = { add: [], remove: [] }
    const sort = (q: Quad, side: 'add' | 'remove') => {
      const c = this.collectionOf(q)
      if (!c) return void rest[side].push(q)
      routed ??= new Map()
      let d = routed.get(c)
      if (!d) routed.set(c, (d = { add: [], remove: [] }))
      d[side].push(this.f.quad(q.subject, q.predicate, q.object, c.g))
    }
    for (const q of delta.add) sort(q, 'add')
    for (const q of delta.remove) sort(q, 'remove')
    if (!routed) return delta
    for (const [c, d] of routed) this.submit(c, d)
    return rest
  }

  /** The collection a triple of the input graph is about: its subject minted under it, or its tree:member. */
  private collectionOf(q: Quad): Collection | undefined {
    const s = q.subject.value
    if (q.predicate.value === MEMBER) {
      const c = this.collections.get(s)
      if (c) return c
    }
    if (q.subject.termType !== 'NamedNode') return undefined
    const i = s.indexOf('/~')
    if (i < 0) return undefined
    const c = this.collections.get(s.slice(0, i))
    // Fragment nodes and the horizon are minted under the collection too, but are none of its members.
    return c && !s.startsWith(c.iri + '/~fragment-') && s !== c.iri + '/~horizon' ? c : undefined
  }

  private submit(c: Collection, d: Delta) {
    if (c.queue.length || c.restoring || this.waits(c, d)) {
      c.queue.push(d)
      this.drain(c)
      return
    }
    this.applyNow(c, d)
  }

  /**
   * Whether a write needs fragments that are not in memory: those of the members it is about, or, for a
   * member it adds (its tree:member), the one its key falls in. 'lookup': a member's fragment is to be found
   * in storage first (`found`, once looked up: null where storage has none, a new member).
   */
  private waits(c: Collection, d: Delta, found?: Map<string, Fragment | null>): Fragment[] | 'lookup' | undefined {
    if (c.fragments.every((fr) => fr.loaded || fr.lost)) return undefined
    const need = new Set<Fragment>()
    const adding = new Set<string>()
    for (const x of d.add) if (x.predicate.value === MEMBER && x.subject.value === c.iri) adding.add(x.object.value)
    const placed = (m: string) => {
      const fr = this.locate(c, this.keyFor(c, m, d.add).key)
      if (fr && !fr.loaded && !fr.lost) need.add(fr)
    }
    let lookup = false
    for (const q of [...d.add, ...d.remove]) {
      const m = this.memberOf(c, q)
      if (!m || c.fragmentOf.has(m)) continue
      const known = found?.get(m)
      if (known) {
        if (!known.loaded && !known.lost) need.add(known)
      } else if (known === null || adding.has(m)) placed(m)
      else lookup = true
    }
    if (lookup) return 'lookup'
    return need.size ? [...need] : undefined
  }

  /** Apply held writes in order, each once the fragments it needs are in. */
  private drain(c: Collection) {
    if (c.draining) return
    c.draining = this.track(
      (async () => {
        if (c.restoring) await c.restoring
        let tries = 0
        while (c.queue.length && !this.gone) {
          const d = c.queue[0]!
          let found: Map<string, Fragment | null> | undefined
          let need = this.waits(c, d)
          if (need === 'lookup') {
            found = await this.lookup(c, d)
            need = this.waits(c, d, found)
          }
          if (need && need !== 'lookup' && tries++ < 3) {
            await Promise.all(need.map((fr) => this.load(c, fr)))
            continue
          }
          tries = 0
          if (this.lostMember(c, d, found)) {
            // A fragment that cannot come back: what is about its members cannot be applied.
            this.opts.report?.(`a write to <${c.iri}> is about members storage could not read back: it is not applied`)
            c.queue.shift()
            continue
          }
          c.queue.shift()
          if (!this.runtime.ended) this.runtime.transaction(() => this.applyNow(c, d))
        }
      })().finally(() => (c.draining = undefined)),
    )
  }

  /** Whether a write is about a member of a lost fragment. */
  private lostMember(c: Collection, d: Delta, found?: Map<string, Fragment | null>): boolean {
    for (const q of [...d.add, ...d.remove]) {
      const m = this.memberOf(c, q)
      if (m && !c.fragmentOf.has(m) && found?.get(m)?.lost) return true
    }
    return false
  }

  /** Where members not in memory are stored (null: nowhere, a new member). */
  private async lookup(c: Collection, d: Delta): Promise<Map<string, Fragment | null>> {
    const out = new Map<string, Fragment | null>()
    for (const q of [...d.add, ...d.remove]) {
      const m = this.memberOf(c, q)
      if (!m || c.fragmentOf.has(m) || out.has(m)) continue
      const id = this.backend ? await this.backend.get(this.k(c, 'm', m)).catch(() => undefined) : undefined
      out.set(m, (id !== undefined && c.fragments.find((fr) => fr.id === Number(id))) || null)
    }
    return out
  }

  private applyNow(c: Collection, d: Delta) {
    const effective = this.runtime.direct(() => this.runtime.write(c.graph, d))
    if (!effective.add.length && !effective.remove.length) return
    const touched = this.count(c, effective)
    const now = ++this.seq
    for (const fr of touched) fr.lastNeeded = now
    this.reshape(c, touched)
    for (const fr of touched) if (c.fragments.includes(fr)) this.writeNode(c, fr)
    this.horizon(c)
    for (const w of this.windows.values()) if (w.collection === c && (!w.endsAt || [...touched].some((fr) => w.needs.has(fr)))) this.refresh(w)
    this.schedule()
  }

  // --- nodes, horizon, figures -------------------------------------------------------------------------

  /** A fragment's node in urn:semblance:retention, as it is now (or `override` applied). */
  private writeNode(c: Collection, fr: Fragment, override?: { remove: Quad[] }) {
    const f = this.f
    const g = f.namedNode(RETENTION_GRAPH)
    if (override) {
      this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, { add: [], remove: override.remove }))
      return
    }
    const n = f.namedNode(fr.iri)
    const int = (x: number) => f.literal(String(x), f.namedNode(XSD_INTEGER))
    const bool = (x: boolean) => f.literal(String(x), f.namedNode(XSD_BOOLEAN))
    const next = [
      f.quad(n, f.namedNode(RDF_TYPE), f.namedNode(RET + 'Fragment'), g),
      f.quad(n, f.namedNode(RET + 'of'), c.node, g),
      f.quad(n, f.namedNode(RET + 'count'), int(fr.count), g),
      f.quad(n, f.namedNode(RET + 'loaded'), bool(fr.loaded), g),
    ]
    if (fr.first) next.push(f.quad(n, f.namedNode(RET + 'first'), fr.first.term as never, g))
    if (fr.last) next.push(f.quad(n, f.namedNode(RET + 'last'), fr.last.term as never, g))
    if (fr.lost) next.push(f.quad(n, f.namedNode(RET + 'lost'), bool(true), g))
    const was = new Set(fr.node.map(key))
    const now = new Set(next.map(key))
    const d = { add: next.filter((q) => !was.has(key(q))), remove: fr.node.filter((q) => !now.has(key(q))) }
    fr.node = next
    if (d.add.length || d.remove.length) this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, d))
  }

  /** The collection's horizon (c:HorizonList, the Memory tool): members in memory, out of it, unwritten, unsaved. */
  private horizon(c: Collection) {
    const f = this.f
    const g = f.namedNode(RETENTION_GRAPH)
    const h = f.namedNode(c.iri + '/~horizon')
    const int = (x: number) => f.literal(String(x), f.namedNode(XSD_INTEGER))
    let inMemory = 0
    let out = 0
    let pending = 0
    let unsaved = 0
    for (const fr of c.fragments) {
      if (fr.loaded) inMemory += fr.count
      else out += fr.count
      if (fr.loaded && this.backend && this.dirty(fr)) pending += fr.count
      if (fr.unsaved) unsaved += fr.count
    }
    const next = [
      f.quad(h, f.namedNode(RDF_TYPE), f.namedNode(RET + 'Horizon'), g),
      f.quad(h, f.namedNode(RET + 'of'), c.node, g),
      f.quad(h, f.namedNode(RET + 'inMemory'), int(inMemory), g),
      f.quad(h, f.namedNode(RET + 'offloaded'), int(out), g),
      f.quad(h, f.namedNode(RET + 'pending'), int(pending), g),
      f.quad(h, f.namedNode(RET + 'unsaved'), int(unsaved), g),
    ]
    const was = new Set(c.horizon.map(key))
    const now = new Set(next.map(key))
    const d = { add: next.filter((q) => !was.has(key(q))), remove: c.horizon.filter((q) => !now.has(key(q))) }
    c.horizon = next
    if ((d.add.length || d.remove.length) && !this.runtime.ended) this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, d))
  }

  /** Each changed fragment's summary figures, from its members in memory (ret:Summary). */
  private figures(c: Collection) {
    if (!c.summaries.length) return
    const f = this.f
    const store = this.runtime.store
    const due = c.fragments.filter((fr) => fr.loaded && fr.figuresDue)
    if (!due.length) return
    this.prefixes ??= prefixesFor(store)
    this.runtime.transaction(() => {
      for (const fr of due) {
        fr.figuresDue = false
        const values = `VALUES ?fragment { <${fr.iri}> } `
        const next: Quad[] = []
        for (const text of c.summaries) {
          const q = this.prefixes + '\n' + text.replace(/WHERE\s*\{/gi, (w) => w + ' ' + values)
          try {
            for (const x of store.construct(q, [f.namedNode(RETENTION_GRAPH)])) if (x.subject.value === fr.iri) next.push(f.quad(x.subject, x.predicate, x.object, f.namedNode(RETENTION_GRAPH)))
          } catch (e) {
            this.opts.report?.(`<${c.iri}>'s summary failed: ${(e as Error).message}`)
          }
        }
        const was = new Set(fr.figures.map(key))
        const now = new Set(next.map(key))
        const d = { add: next.filter((q) => !was.has(key(q))), remove: fr.figures.filter((q) => !now.has(key(q))) }
        fr.figures = next
        if (d.add.length || d.remove.length) {
          this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, d))
          // The node's record holds the figures: it is written again.
          fr.nodeDirty = true
        }
      }
    })
  }

  // --- windows -----------------------------------------------------------------------------------------

  /** A window's members again: its fragments brought in first (it shows what it showed, loading, until they are). */
  private refresh(w: Window) {
    const c = w.collection
    if (c.restoring) return
    let end = c.fragments.length - 1
    if (w.endsAt) {
      const fr = c.fragmentOf.get(w.endsAt)
      if (!fr) {
        this.loading(w, true)
        void this.track(
          this.lookup(c, { add: [this.f.quad(this.f.namedNode(w.endsAt), this.f.namedNode(RDF_TYPE), this.f.namedNode(RDF_TYPE))], remove: [] }).then(async (found) => {
            const at = found.get(w.endsAt!)
            if (at) await this.load(c, at)
            if (this.windows.get(w.iri) === w && !this.gone) this.runtime.transaction(() => this.refresh(w))
          }),
        )
        return
      }
      end = c.fragments.indexOf(fr)
    }
    const covering: Fragment[] = []
    let n = 0
    for (let i = end; i >= 0 && n < w.size + (i === end && w.endsAt ? this.after(c, c.fragments[i]!, w.endsAt) : 0); i--) {
      covering.push(c.fragments[i]!)
      n += c.fragments[i]!.count
    }
    const now = ++this.seq
    for (const fr of covering) fr.lastNeeded = now
    w.needs = new Set(covering)
    const out = covering.filter((fr) => !fr.loaded && !fr.lost)
    if (out.length) {
      this.loading(w, true)
      void this.track(Promise.all(out.map((fr) => this.load(c, fr))).then(() => this.windows.get(w.iri) === w && !this.runtime.ended && this.runtime.transaction(() => this.refresh(w))))
      return
    }
    const members: string[] = []
    let missing = 0
    for (const fr of covering) {
      if (fr.lost) missing += fr.count
      else for (const m of fr.members) members.push(m)
    }
    members.sort((a, b) => compare(c.keyOf.get(a)!.key, c.keyOf.get(b)!.key))
    let stop = members.length
    if (w.endsAt) stop = members.indexOf(w.endsAt) + 1
    const shown = members.slice(Math.max(0, stop - w.size), stop)
    // The targets of shown members' followed links (one hop) are needed too.
    const targets: string[] = []
    if (c.follows.length) {
      const store = this.runtime.store
      for (const m of shown) for (const p of c.follows) for (const q of store.match(this.f.namedNode(m), this.f.namedNode(p), null, c.g)) targets.push(q.object.value)
    }
    for (const t of targets) {
      const fr = c.fragmentOf.get(t)
      if (fr) w.needs.add(fr)
    }
    const unknown = targets.filter((t) => !c.fragmentOf.has(t))
    if (unknown.length && !c.fragments.every((fr) => fr.loaded))
      void this.track(
        this.lookup(c, { add: unknown.map((t) => this.f.quad(this.f.namedNode(t), this.f.namedNode(RDF_TYPE), this.f.namedNode(RDF_TYPE))), remove: [] }).then(async (found) => {
          const frs = [...new Set([...found.values()].filter((x): x is Fragment => !!x && !x.loaded && !x.lost))]
          for (const fr of frs) w.needs.add(fr)
          await Promise.all(frs.map((fr) => this.load(c, fr)))
        }),
      )
    w.missing = missing
    this.show(w, new Set(shown))
  }

  /** Members of a fragment after a given one (in order). */
  private after(c: Collection, fr: Fragment, m: string): number {
    const k = c.keyOf.get(m)?.key
    if (k === undefined) return 0
    let n = 0
    for (const x of fr.members) if (compare(c.keyOf.get(x)!.key, k) > 0) n++
    return n
  }

  private loading(w: Window, on: boolean) {
    if (w.loading === on) return
    w.loading = on
    this.writeWindow(w)
  }

  private show(w: Window, shown: Set<string>) {
    w.shows = shown
    w.loading = false
    this.writeWindow(w)
  }

  private writeWindow(w: Window) {
    const f = this.f
    const g = f.namedNode(RETENTION_GRAPH)
    const n = f.namedNode(w.iri)
    const next: Quad[] = [...w.shows].map((m) => f.quad(n, f.namedNode(RET + 'shows'), f.namedNode(m), g))
    if (w.loading) next.push(f.quad(n, f.namedNode(RET + 'loading'), f.literal('true', f.namedNode(XSD_BOOLEAN)), g))
    if (w.missing) next.push(f.quad(n, f.namedNode(RET + 'missing'), f.literal(String(w.missing), f.namedNode(XSD_INTEGER)), g))
    const was = new Set(w.written.map(key))
    const now = new Set(next.map(key))
    const d = { add: next.filter((q) => !was.has(key(q))), remove: w.written.filter((q) => !now.has(key(q))) }
    w.written = next
    if ((d.add.length || d.remove.length) && !this.runtime.ended) this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, d))
  }

  private unshow(w: Window) {
    this.windows.delete(w.iri)
    w.shows = new Set()
    w.loading = false
    w.missing = 0
    this.writeWindow(w)
  }

  // --- loading and leaving -----------------------------------------------------------------------------

  /** Bring a fragment back from storage, as one change (a fragment that cannot be read is lost). */
  load(c: Collection, fr: Fragment): Promise<void> {
    if (fr.loaded || fr.lost) return Promise.resolve()
    if (fr.loading) return fr.loading
    const b = this.backend
    fr.loading = this.track(
      (async () => {
        let quads: Map<string, Quad>
        try {
          if (!b) throw new Error('no storage')
          const base = await b.getBytes!(this.k(c, 'f', fr.id))
          if (!base) throw new Error('not in storage')
          quads = new Map(decodeTriples(base, c.g, this.f).map((q) => [key(q), q]))
          for (let i = 1; i <= fr.chunks; i++) {
            const bytes = await b.getBytes!(`${this.k(c, 'f', fr.id)}#${i}`)
            if (!bytes) throw new Error(`change ${i} not in storage`)
            const { add, remove } = decodeChange(bytes, c.g, this.f)
            for (const q of remove) quads.delete(key(q))
            for (const q of add) quads.set(key(q), q)
          }
        } catch (e) {
          if (this.stopped || this.runtime.ended) return
          this.opts.report?.(`a fragment of <${c.iri}> could not be read back: ${(e as Error).message}`)
          this.runtime.transaction(() => this.lose(c, fr))
          return
        }
        if (this.stopped || this.runtime.ended || fr.loaded || !c.fragments.includes(fr)) return
        this.runtime.transaction(() => {
          const add = [...quads.values()]
          const effective = this.runtime.direct(() => this.runtime.write(c.graph, { add, remove: [] }))
          this.takeIn(c, fr, effective.add.length ? effective.add : add)
          fr.loaded = true
          fr.lastNeeded = ++this.seq
          this.writeNode(c, fr)
          this.horizon(c)
          if (c.wholeWanted && c.fragments.every((x) => x.loaded || x.lost)) {
            c.wholeWanted = false
            for (const e of this.engines) e.wake()
          }
        })
      })().finally(() => (fr.loading = undefined)),
    )
    return fr.loading
  }

  /** A fragment's triples, read back, as its members. */
  private takeIn(c: Collection, fr: Fragment, quads: Quad[]) {
    const members = new Set<string>()
    for (const q of quads) if (q.subject.value === c.iri && q.predicate.value === MEMBER) members.add(q.object.value)
    for (const q of quads) {
      const m = this.memberOf(c, q)
      if (m) members.add(m)
    }
    for (const m of members) {
      c.fragmentOf.set(m, fr)
      c.keyOf.set(m, this.keyFor(c, m, quads))
      c.subjectsOf.set(m, new Set([this.f.namedNode(m)]))
      c.owner.set(m, m)
      c.triplesOf.set(m, 0)
      fr.members.add(m)
    }
    const ordered = [...quads.filter((q) => q.subject.termType !== 'BlankNode'), ...quads.filter((q) => q.subject.termType === 'BlankNode')]
    for (const q of ordered) {
      const m = this.memberOf(c, q)
      if (!m || !members.has(m)) continue
      if (q.subject.value !== m && q.subject.value !== c.iri && !c.owner.has(q.subject.value)) this.own(c, m, q.subject)
      if (q.object.termType === 'BlankNode' && !c.owner.has(q.object.value)) this.own(c, m, q.object)
      c.triplesOf.set(m, c.triplesOf.get(m)! + 1)
    }
    fr.count = members.size
    fr.triples = quads.length
    this.narrow(c, fr)
    this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, { add: this.holds(c, fr), remove: [] }))
  }

  private lose(c: Collection, fr: Fragment) {
    fr.lost = true
    this.writeNode(c, fr)
    if (!c.raised.has('lost')) {
      c.raised.add('lost')
      this.opts.emit?.(RET + 'Lost', c.iri)
    }
    for (const w of this.windows.values()) if (w.collection === c && w.needs.has(fr)) this.refresh(w)
  }

  /** A fragment's triples in memory: its members', what is minted under them and the blank nodes they reach, their tree:member. */
  private closure(c: Collection, fr: Fragment): Quad[] {
    const store = this.runtime.store
    const out: Quad[] = []
    for (const m of fr.members) {
      for (const s of c.subjectsOf.get(m) ?? []) out.push(...store.match(s as NamedNode, null, null, c.g))
      out.push(...store.match(c.node, this.f.namedNode(MEMBER), this.f.namedNode(m), c.g))
    }
    return out
  }

  /** Whether a fragment may leave now: in memory, written, needed by no reader. */
  private free(c: Collection, fr: Fragment): boolean {
    if (!fr.loaded || fr.loading || this.dirty(fr) || fr.unsaved || c.queue.length || c.wholeWanted || this.pinned(c)) return false
    for (const w of this.windows.values()) if (w.collection === c && w.needs.has(fr)) return false
    return true
  }

  /** Take a written fragment out of memory, as one change. */
  private leave(c: Collection, fr: Fragment): number {
    const quads = this.closure(c, fr)
    this.runtime.transaction(() => {
      this.runtime.direct(() => this.runtime.write(RETENTION_GRAPH, { add: [], remove: this.holds(c, fr) }))
      for (const m of [...fr.members]) {
        this.part(c, fr, m)
        fr.count++
      }
      this.runtime.direct(() => this.runtime.write(c.graph, { add: [], remove: quads }))
      fr.loaded = false
      fr.figuresDue = false
      this.writeNode(c, fr)
      this.horizon(c)
    })
    return quads.length
  }

  /**
   * What memory keeps of owned data no reader needs: `keep` triples (the budget's ret:keepOwned) at Normal,
   * half of it at Elevated, none at Critical. Fragments needed longest ago leave first, those already written
   * before those that must be written first. Returns how many triples left.
   */
  async relieve(level: 'normal' | 'elevated' | 'critical', keep = Infinity): Promise<number> {
    const budget = level === 'critical' ? 0 : level === 'elevated' ? keep / 2 : keep
    if (!Number.isFinite(budget) && level !== 'critical') return 0
    let freed = 0
    for (const c of this.collections.values()) {
      if (c.restoring) await c.restoring
      if (!(await this.mayLeave(c)) || this.gone) continue
      let owned = 0
      for (const fr of c.fragments) if (fr.loaded && !this.needed(c, fr)) owned += fr.triples
      if (owned <= budget) continue
      if (c.fragments.some((fr) => fr.loaded && this.dirty(fr))) await this.flush()
      if (this.gone) return freed
      const order = c.fragments.filter((fr) => this.free(c, fr)).sort((a, b) => a.lastNeeded - b.lastNeeded)
      for (const fr of order) {
        if (owned <= budget) break
        if (!this.free(c, fr)) continue
        owned -= fr.triples
        freed += this.leave(c, fr)
      }
    }
    return freed
  }

  private needed(c: Collection, fr: Fragment): boolean {
    for (const w of this.windows.values()) if (w.collection === c && w.needs.has(fr)) return true
    return false
  }

  /**
   * Bring back the fragments most recently out of memory, up to `n` members (Show older in the Memory
   * tool, ret:recall on a fragmented collection). Returns how many came back.
   */
  async recall(iri: string, n: number): Promise<number> {
    const c = this.collections.get(iri)
    if (!c) return 0
    let count = 0
    const out = c.fragments.filter((fr) => !fr.loaded && !fr.lost).reverse()
    const take: Fragment[] = []
    for (const fr of out) {
      if (count >= n) break
      take.push(fr)
      count += fr.count
    }
    await Promise.all(take.map((fr) => this.load(c, fr)))
    return count
  }

  // --- readers -----------------------------------------------------------------------------------------

  /** Whether some whole reader (a view the runtime maintains over the collection) keeps it in memory. */
  private pinned(c: Collection): boolean {
    for (const q of this.runtime.views.queries()) if (this.kindsOf('view:' + q.iri, q.query).get(c.iri) === 'whole') return true
    // A whole reader evaluated for a focus that is shown keeps the collection in memory.
    for (const p of this.runtime.projections) for (const rule of c.readers) for (const focus of p.engine.foci(rule as never)) if (this.runtime.shows(focus.split('|')[0]!)) return true
    return false
  }

  /** How a query reads each fragmented collection (cached per name and text). */
  private kindsOf(name: string, text: string): Map<string, ReaderKind> {
    const cached = this.kinds.get(name)
    if (cached) return cached
    this.prefixes ??= prefixesFor(this.runtime.store)
    const prefixes = new Map<string, string>()
    for (const m of this.prefixes.matchAll(/PREFIX\s+([\w-]*):\s*<([^>]*)>/gi)) prefixes.set(m[1]!, m[2]!)
    const kinds = classify(text, [...this.collections.values()], prefixes)
    this.kinds.set(name, kinds)
    return kinds
  }

  /** The SPARQL texts that implement a rendering (its rules' sem:construct): a function twin reads as they do. */
  private slotQueries(slot: string): string[] {
    const store = this.runtime.store
    const f = this.f
    const dg = f.defaultGraph()
    const out: string[] = []
    for (const q of store.match(null, f.namedNode(SEM + 'implements'), f.namedNode(slot), dg))
      for (const t of store.match(q.subject, f.namedNode(SEM + 'construct'), null, dg)) out.push(t.object.value)
    return out
  }

  private ruleKinds(iri: string, slot: string): Map<string, ReaderKind> {
    const cached = this.kinds.get('rule:' + slot)
    if (cached) return cached
    const merged = new Map<string, ReaderKind>()
    for (const text of this.slotQueries(slot)) for (const [c, k] of this.kindsOf('text:' + text, text)) if (merged.get(c) !== 'whole') merged.set(c, k)
    this.kinds.set('rule:' + slot, merged)
    void iri
    return merged
  }

  private partial(...nodes: string[]): boolean {
    const id = nodes.join(' ')
    const cached = this.partials.get(id)
    if (cached !== undefined) return cached
    const f = this.f
    const yes = nodes.some((n) => this.runtime.store.match(f.namedNode(n), f.namedNode(RET + 'partial'), null, f.defaultGraph()).some((q) => q.object.value === 'true'))
    this.partials.set(id, yes)
    return yes
  }

  /**
   * Whether a rule's evaluation must wait (Engine.waits): it reads all of a fragmented collection that is
   * not all in memory. Its fragments are brought in, and the engines woken once they are.
   */
  ruleWaits(rule: { iri: string; slot: string; kind: string }): boolean {
    if (!this.collections.size) return false
    const kinds = this.ruleKinds(rule.iri, rule.slot)
    if (!kinds.size) return false
    let wait = false
    for (const [iri, kind] of kinds) {
      if (kind !== 'whole') continue
      const c = this.collections.get(iri)
      if (!c || this.partial(rule.iri, rule.slot)) continue
      c.readers.add(rule)
      if (!this.complete(c)) (wait = true), this.wantWhole(c)
    }
    return wait
  }

  /**
   * Reactions that read all of a fragmented collection not all in memory: their event waits (the bus holds
   * it) until it is. Returns what to wait for, or nothing.
   */
  reactionsWait(reactions: readonly { iri: string; deletes?: string; inserts?: string }[]): Promise<void> | undefined {
    if (!this.collections.size) return undefined
    const waits: Promise<void>[] = []
    for (const r of reactions) {
      for (const text of [r.deletes, r.inserts]) {
        if (!text) continue
        for (const [iri, kind] of this.kindsOf('text:' + text, text)) {
          const c = this.collections.get(iri)
          if (kind !== 'whole' || !c || this.complete(c) || this.partial(r.iri)) continue
          waits.push(this.wantWhole(c))
        }
      }
    }
    return waits.length ? Promise.all(waits).then(() => {}) : undefined
  }

  private complete(c: Collection): boolean {
    return !c.restoring && c.fragments.every((fr) => fr.loaded)
  }

  private wantWhole(c: Collection): Promise<void> {
    c.wholeWanted = true
    return this.track(
      (async () => {
        if (c.restoring) await c.restoring
        await Promise.all(c.fragments.map((fr) => this.load(c, fr)))
      })(),
    )
  }
}

interface StoredNode {
  id: number
  count: number
  triples: number
  chunks: number
  chunkTriples: number
  first?: { k: Key; t: StoredTerm }
  last?: { k: Key; t: StoredTerm }
  figures: [string, StoredTerm][]
}

/** A value of the collection's order as a key: a number when it is one, else its text (an xsd:dateTime as its time). */
function orderKey(t: Term): Key {
  if (t.termType !== 'Literal') return t.value
  const dt = t.datatype.value
  if (/#(integer|decimal|double|float|long|int|short|nonNegativeInteger|positiveInteger)$/.test(dt)) {
    const n = Number(t.value)
    if (Number.isFinite(n)) return n
  }
  if (dt.endsWith('#dateTime')) {
    const ms = Date.parse(t.value)
    if (Number.isFinite(ms)) return ms
  }
  return t.value
}


// Memory pressure (docs/RETENTION.md): a budget in the graph (ret:MemoryBudget), measured in idle
// time, answered in a fixed order, cheapest and safest first.
//
//   0. at every level, past ret:keepDerived: evict the renderings hidden longest, down to the budget;
//   1. evict derived state: the renderings of what is hidden (Runtime.evict, both projections);
//   2. compact the engines (a store that can, GraphStore.compact);
//   3. offload history: what was recalled, and at Critical half of what ret:having policies hold;
//   4. raise ret:Pressure on the budget, for the app's reactions to answer (announced);
//   5. ask the host (onRetention), the last line of defence.
//
// Owned data is never dropped at any step. The level and the figures are graph state, in
// urn:semblance:retention, so the Memory tool and an app's own views read them; ret:simulate makes
// the effect act as if a level held (the tool, tests), and ret:request asks for one step now.
import type { NamedNode, Quad, Term } from '@rdfjs/types'
import type { EventBus } from '../behaviour/events.ts'
import { NS, RETENTION_GRAPH } from '../ns.ts'
import { compactIri, declaredPrefixes } from '../prefixes.ts'
import type { Runtime } from '../runtime.ts'

const RET = NS.ret
const RDF_TYPE = NS.rdf + 'type'
const MIB = 2 ** 20
// What one step of pressure spends on a compaction in slices (ms); idle time carries it on.
const SLICE_MS = 8
// How far back the lowest JS heap figure stands for what the heap retains (ms).
const RETAINED_MS = 20_000
// A short stable key for a minted node's local name (FNV-1a, base 36).
const hash = (s: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

export type Level = 'normal' | 'elevated' | 'critical'

/** What the host is told when the effect's own steps were not enough. */
export interface PressureReport {
  /** 'memory': the budget stayed exceeded; 'storage': the browser refused to take offloaded history. */
  reason: 'memory' | 'storage'
  level: Level
  usedBytes: number
  maxBytes: number
  /** For 'storage': the stream whose history waits in memory, and how many members. */
  stream?: string
  pending?: number
}

/**
 * The host's answer: a new budget (memory), or whether history storage refused may be dropped
 * (storage; without an answer, what waits is kept in memory up to twice its policies' amounts, then
 * the oldest is dropped, counted and announced).
 */
export interface RetentionAnswer {
  maxBytes?: number
  drop?: boolean
}

export type OnRetention = (report: PressureReport) => RetentionAnswer | void | Promise<RetentionAnswer | void>

export interface Sample {
  wasmBytes: number
  /** The JS heap, where the browser reports it. */
  heapBytes?: number
  /**
   * Whether heapBytes already counts the WebAssembly memory. Chromium's usedJSHeapSize is V8's heap
   * and its array buffers' backing stores; up to Chromium 143 the engines' memory was among them
   * (added to wasmBytes, it would count twice), from 151 on it is not (#552).
   */
  heapIncludesWasm?: boolean
}

/**
 * What the JS heap holds per triple, where the browser does not say (WebKit, Firefox, Node): measured
 * on the site (scripts/memory-walk.ts, Chrome, the heap after a full collection at each step of a walk
 * of the examples and of the components with every graph loaded), fitted to its derived and loaded
 * triples: 281 and 311 bytes (#548, #679). A derived triple was 600 when first measured (#552), before
 * the engine's and the HTML index's bookkeeping shrank (#554, #671, #679).
 */
export const HEAP_ESTIMATE = { derivedTriple: 300, triple: 300 }

/** A sample's figures, each counted once: what the page uses, its JS part and its WebAssembly part. */
export function usage(x: Sample, triples: number, derived: number): { used: number; js: number; wasm: number; estimated: boolean } {
  if (x.heapBytes !== undefined) {
    const js = x.heapIncludesWasm ? Math.max(0, x.heapBytes - x.wasmBytes) : x.heapBytes
    return { used: js + x.wasmBytes, js, wasm: x.wasmBytes, estimated: false }
  }
  const js = derived * HEAP_ESTIMATE.derivedTriple + Math.max(0, triples - derived) * HEAP_ESTIMATE.triple
  return { used: js + x.wasmBytes, js, wasm: x.wasmBytes, estimated: true }
}

export interface PressureOptions {
  /** Raises ret:Pressure (its reactions announce it). */
  bus?: EventBus
  /** The last line of defence. */
  onRetention?: OnRetention
  /** A budget for a graph that declares none (mount's maxMemory). */
  maxBytes?: number
  /** How to measure (tests replace it). */
  sample?: () => Sample
  /** How often to measure (ms, default 2000), in idle time. */
  every?: number
  /** After a step changed the graph (to patch the DOM). */
  onChange?: () => void
}

/** The engines' WebAssembly memory and, where the browser reports it, the JS heap. */
export function measure(runtime: Runtime): Sample {
  const store = runtime.store
  const wasmBytes = store.memoryBytes?.() ?? (store as unknown as { engine?: { x?: { memory?: WebAssembly.Memory } } }).engine?.x?.memory?.buffer.byteLength ?? 0
  const memory = (globalThis.performance as unknown as { memory?: { usedJSHeapSize: number } } | undefined)?.memory
  const heapBytes = memory?.usedJSHeapSize
  return { wasmBytes, heapBytes, heapIncludesWasm: heapBytes !== undefined && heapBytes >= wasmBytes && heapCountsWasm() }
}

/**
 * Whether this browser's performance.memory counts WebAssembly memory in usedJSHeapSize. Measured
 * (#552): Chromium 143 does, 151 and 157 do not; the versions between are taken as not doing it, so
 * that the engines' memory is counted twice there rather than missed.
 */
export function heapCountsWasm(userAgent = globalThis.navigator?.userAgent ?? ''): boolean {
  const major = Number(/Chrom(?:e|ium)\/(\d+)/.exec(userAgent)?.[1])
  return Number.isFinite(major) && major <= 143
}

export class MemoryPressure {
  private escalation = 0
  private raised = false
  private asked = false
  private evicted = 0
  private compacted = 0
  private usage = new Set<string>()
  private written = new Map<string, string>()
  /** The JS heap figures of the last RETAINED_MS, for what is retained of it. */
  private heapSeen: { at: number; js: number }[] = []
  private timer?: ReturnType<typeof setInterval>
  /** Whether idle time is carrying the store's upkeep on (upkeep). */
  private upkeeping = false
  level: Level = 'normal'

  constructor(
    readonly runtime: Runtime,
    readonly opts: PressureOptions = {},
  ) {
    // History the browser refused to store, waiting in memory past its bound: the host decides.
    const ask = opts.onRetention
    if (ask)
      runtime.retention.opts.onStorage = async (stream, waiting) => {
        const answer = await ask({ reason: 'storage', level: this.level, usedBytes: 0, maxBytes: 0, stream, pending: waiting })
        return answer?.drop === false ? 'keep' : 'drop'
      }
  }

  private get f() {
    return this.runtime.store.factory
  }

  /** The budget node: the graph's ret:MemoryBudget, or one made for the host's maxBytes. */
  budget(): NamedNode | undefined {
    const store = this.runtime.store
    const f = this.f
    const found = store.match(null, f.namedNode(RDF_TYPE), f.namedNode(RET + 'MemoryBudget'), f.defaultGraph())[0]?.subject
    if (found) return found as NamedNode
    if (this.opts.maxBytes === undefined) return undefined
    const b = f.namedNode('urn:semblance:memory')
    this.runtime.apply({ remove: [], add: [f.quad(b, f.namedNode(RDF_TYPE), f.namedNode(RET + 'MemoryBudget')), f.quad(b, f.namedNode(RET + 'maxBytes'), f.literal(String(this.opts.maxBytes), f.namedNode(NS.xsd + 'integer')))] })
    return b
  }

  private one(s: Term, p: string): Term | undefined {
    return this.runtime.store.match(s as NamedNode, this.f.namedNode(p), null, this.f.defaultGraph())[0]?.object
  }

  /** Measure in idle time, every `every` ms, and act on requests as they are written. Returns a stop. */
  attach(): () => void {
    const stopInput = this.runtime.onInput((graph, delta) => {
      if (graph !== undefined) return
      const asks = (q: Quad) => [RET + 'request', RET + 'simulate', RET + 'maxMiB', RET + 'maxBytes'].includes(q.predicate.value) || (q.predicate.value === NS.c + 'value' && this.controls(q.subject))
      if (delta.add.some(asks)) queueMicrotask(() => void this.step())
    })
    this.timer = setInterval(() => this.idle(() => void this.step()), this.opts.every ?? 2000)
    const stopEnd = this.runtime.onEnd(() => this.stop())
    return () => {
      stopInput()
      stopEnd()
      this.stop()
    }
  }

  private idle(run: (deadline?: IdleDeadline) => void) {
    const g = globalThis as { requestIdleCallback?: (f: (deadline: IdleDeadline) => void, o?: { timeout: number }) => void }
    if (g.requestIdleCallback) g.requestIdleCallback(run, { timeout: 1000 })
    else setTimeout(run, 0)
  }

  /**
   * Carry the store's upkeep on in idle time while it says more is left (a compaction in flight, the
   * sweep after one), as the page's idle warming does. A measurement gives it one slice; once warming
   * has stopped, a copy at a slice per measurement would hold both instances for minutes (#555).
   */
  private upkeep() {
    if (this.upkeeping || !this.timer) return
    this.upkeeping = true
    const run = (deadline?: IdleDeadline) => {
      const more = !this.runtime.ended && !!this.timer && !!this.runtime.store.maintain?.(deadline ? Math.max(2, deadline.timeRemaining() - 1) : SLICE_MS)
      if (more) this.idle(run)
      else this.upkeeping = false
    }
    this.idle(run)
  }

  /** Whether a node is the control a budget follows (ret:maxFrom). */
  private controls(node: Term): boolean {
    return this.runtime.store.match(null, this.f.namedNode(RET + 'maxFrom'), node as NamedNode, this.f.defaultGraph()).length > 0
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** One measurement, and what its level asks for. */
  async step(): Promise<Level> {
    if (this.runtime.ended) return this.level
    const b = this.budget()
    if (!b) return this.level
    const f = this.f
    const store = this.runtime.store
    // Requests first: a person asked for a step now.
    for (const q of store.match(b, f.namedNode(RET + 'request'), null, f.defaultGraph())) {
      if (q.object.value === RET + 'Evict') this.evict(Infinity)
      if (q.object.value === RET + 'OffloadNow') this.offload('critical')
      if (q.object.value === RET + 'CompactNow') this.compact()
      if (q.object.value === RET + 'Measure') this.measureUsage(b)
      this.runtime.apply({ add: [], remove: [q] })
    }
    const maxBytes = this.maxBytes(b)
    const x = (this.opts.sample ?? (() => measure(this.runtime)))()
    const triples = store.size?.() ?? 0
    // Each counted once (Chromium's heap figure holds the engines' memory); without a heap figure
    // (outside Chromium), the store's triples stand in for what the heap holds.
    const u = usage(x, triples, this.derived())
    // The JS heap figure holds what V8 has not collected yet: between major collections it grows to
    // several times what is retained (a walk of the site's examples, Chrome 157: ~150 MB retained,
    // ~690 MB before the collection, #553). The level follows what is retained, the heap's lowest
    // figure of the last RETAINED_MS, which a major collection sets, not the garbage in between.
    const now = performance.now()
    if (!u.estimated) this.heapSeen.push({ at: now, js: u.js })
    while (this.heapSeen.length && this.heapSeen[0]!.at < now - RETAINED_MS) this.heapSeen.shift()
    const retained = u.estimated || !this.heapSeen.length ? u.js : Math.min(...this.heapSeen.map((h) => h.js))
    const used = retained + u.wasm
    const elevatedAt = Number(this.one(b, RET + 'elevatedAt')?.value ?? 0.8)
    const measured: Level = used >= maxBytes ? 'critical' : used >= maxBytes * elevatedAt ? 'elevated' : 'normal'
    const simulated = this.one(b, RET + 'simulate')?.value
    const level: Level = simulated === RET + 'Critical' ? 'critical' : simulated === RET + 'Elevated' ? 'elevated' : simulated === RET + 'Normal' ? 'normal' : measured
    this.level = level
    this.runtime.pressure = level
    // A budget for derived state (ret:keepDerived), at every level: past it, what is hidden and was
    // shown or prepared longest ago loses its renderings, down to nine tenths of it, so that a long
    // visit keeps the last pages ready, not every page it ever showed.
    const keep = Number(this.one(b, RET + 'keepDerived')?.value ?? Infinity)
    const derived = this.derived()
    const excess = Number.isFinite(keep) && derived > keep ? derived - Math.floor(keep * 0.9) : 0
    const keepOwned = Number(this.one(b, RET + 'keepOwned')?.value ?? Infinity)
    if (level === 'normal') {
      this.escalation = 0
      this.raised = this.asked = false
      if (excess) this.evict(excess)
      // Owned data no reader needs, past ret:keepOwned (§9.6), as derived state past ret:keepDerived.
      if (Number.isFinite(keepOwned)) void this.runtime.fragments.relieve('normal', keepOwned)
      // The store's own upkeep a slice at a time (compaction, collection), also once idle warming
      // has stopped: a compaction it put off (the store's interval after a swap) comes on a quiet page.
      if (store.maintain?.(SLICE_MS)) this.upkeep()
    } else {
      // 1, 2, 3: evict, compact, offload.
      this.evict(level === 'critical' ? Infinity : Math.max(Math.ceil(derived * 0.25), excess))
      // A compaction copies the whole store: only when live state is below most of the memory
      // (after the eviction above), so lasting pressure does not copy a store that cannot shrink.
      // At Elevated it starts (or continues) one a slice at a time, which idle time carries on;
      // at Critical it finishes now.
      if (level === 'critical') this.compact({ below: 0.9 })
      else if (this.compactSlice({ below: 0.75 })) this.upkeep()
      this.offload(level, keepOwned)
      if (level === 'critical') this.escalation++
      // 4: the app's reactions, once a crossing.
      if (level === 'critical' && this.escalation >= 2 && !this.raised && this.opts.bus) {
        this.raised = true
        this.opts.bus.emit(RET + 'Pressure', b.value)
      }
      // 5: the host, last.
      if (level === 'critical' && this.escalation >= 3 && !this.asked && this.opts.onRetention) {
        this.asked = true
        const answer = await this.opts.onRetention({ reason: 'memory', level, usedBytes: used, maxBytes })
        if (answer?.maxBytes && !this.runtime.ended) {
          const p = f.namedNode(RET + 'maxBytes')
          this.runtime.apply({ remove: store.match(b, p, null, f.defaultGraph()), add: [f.quad(b, p, f.literal(String(Math.round(answer.maxBytes)), f.namedNode(NS.xsd + 'integer')))] })
        }
      }
    }
    this.report(b, { level, used, wasm: x.wasmBytes, heap: u.estimated ? undefined : u.js, triples, derived: this.derived() })
    if (!this.runtime.ended) this.opts.onChange?.()
    return level
  }

  private maxBytes(b: Term): number {
    const bytes = this.one(b, RET + 'maxBytes')
    if (bytes) return Number(bytes.value)
    const mib = this.one(b, RET + 'maxMiB')
    if (mib) return Number(mib.value) * MIB
    const control = this.one(b, RET + 'maxFrom')
    const set = control && this.one(control, NS.c + 'value')
    if (set) return Number(set.value) * MIB
    return this.opts.maxBytes ?? Infinity
  }

  /** Derived triples across projections (what eviction can release). */
  private derived(): number {
    return this.runtime.projections.reduce((n, p) => n + p.engine.derivedSize, 0)
  }

  private evict(limit: number) {
    this.evicted += this.runtime.evict(limit)
  }

  /** Compact the store where it can, and count what it gave back. */
  private compact(opts?: { below?: number }) {
    this.count(this.runtime.store.compact?.(opts))
  }

  /** One slice of a compaction (a store that compacts in slices), else the whole of one; whether one may still be in flight. */
  private compactSlice(opts: { below?: number }): boolean {
    const store = this.runtime.store
    if (!store.compactStep) return this.compact(opts), false
    const done = store.compactStep(SLICE_MS, opts)
    this.count(done)
    // Not swapped in this slice: one may be in flight, which the store's upkeep carries on.
    return !done
  }

  private count(done: { before: number; after: number } | undefined) {
    if (done) this.compacted += Math.max(0, done.before - done.after)
  }

  /**
   * ret:Measure: what each graph holds, the classes with the most instances and the host's
   * structures, as ret:Usage nodes under the budget (replacing the last measurement). Counted by the
   * store's own SPARQL, so nothing is copied out of it; on request only, as it reads everything.
   */
  measureUsage(b: NamedNode): void {
    const store = this.runtime.store
    const f = this.f
    const nn = (iri: string) => f.namedNode(iri)
    const int = (n: number) => f.literal(String(n), nn(NS.xsd + 'integer'))
    const g = nn(RETENTION_GRAPH)
    const add: Quad[] = []
    const fresh = new Set<string>()
    const node = (kind: string, key: string, of: [string, Term], n: [string, number], extra: Quad[] = []) => {
      const u = nn(`${b.value}/~${kind}-${hash(key)}`)
      fresh.add(u.value)
      add.push(f.quad(u, nn(RDF_TYPE), nn(RET + kind[0]!.toUpperCase() + kind.slice(1) + 'Usage'), g), f.quad(u, nn(RET + 'usageOf'), b, g), f.quad(u, nn(of[0]), of[1] as NamedNode, g), f.quad(u, nn(n[0]), int(n[1]), g), ...extra.map((q) => f.quad(u, q.predicate as NamedNode, q.object as NamedNode, g)))
    }
    const count = (rows: Map<string, Term>[], v = 'n') => Number(rows[0]?.get(v)?.value ?? 0)
    const dg = [f.defaultGraph()]
    const run = (q: string) => {
      try {
        return store.select(q, dg)
      } catch {
        return []
      }
    }
    node('graph', '', [RET + 'graph', nn(RET + 'DefaultGraph')], [RET + 'triples', count(run('SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }'))])
    for (const r of run('SELECT ?g (COUNT(*) AS ?n) WHERE { GRAPH ?g { ?s ?p ?o } } GROUP BY ?g')) {
      const graph = r.get('g')
      if (graph?.termType === 'NamedNode') node('graph', graph.value, [RET + 'graph', graph], [RET + 'triples', Number(r.get('n')?.value ?? 0)])
    }
    const limit = Number(this.one(b, RET + 'usageLimit')?.value ?? 25)
    const classes = run(`SELECT ?c (COUNT(?s) AS ?n) WHERE { { ?s a ?c } UNION { GRAPH ?g { ?s a ?c } } } GROUP BY ?c ORDER BY DESC(?n) LIMIT ${Math.max(1, Math.floor(limit))}`)
    // Labels repeat across vocabularies (h:Button, c:Button): a class is shown by its prefixed name.
    const prefixes = { ...NS, ...declaredPrefixes(store) } as Record<string, string>
    for (const r of classes) {
      const c = r.get('c')
      if (c?.termType === 'NamedNode') node('class', c.value, [RET + 'class', c], [RET + 'instances', Number(r.get('n')?.value ?? 0)], [f.quad(c, nn(RET + 'name'), f.literal(compactIri(c.value, prefixes)))])
    }
    // A footprint's `<name>Bytes` is the estimated bytes of its structure `<name>` (src/small.ts).
    const structures = this.structures()
    for (const [name, entries] of Object.entries(structures)) {
      if (name.endsWith('Bytes') && name.slice(0, -5) in structures) continue
      const bytes = structures[name + 'Bytes']
      node('structure', name, [RET + 'structure', f.literal(name)], [RET + 'entries', entries], bytes === undefined ? [] : [f.quad(b, nn(RET + 'bytes'), int(bytes))])
    }
    const remove = [...this.usage].filter((u) => !fresh.has(u)).flatMap((u) => store.match(nn(u), null, null, g))
    for (const u of fresh) remove.push(...store.match(nn(u), null, null, g))
    const at = nn(RET + 'measuredAt')
    remove.push(...store.match(b, at, null, g))
    add.push(f.quad(b, at, f.literal(new Date().toISOString(), nn(NS.xsd + 'dateTime')), g))
    this.usage = fresh
    this.runtime.write(RETENTION_GRAPH, { add, remove })
  }

  /** The host's structures by name: each projection's engine and index, the views, and the runtime's and store's own where they report one. */
  private structures(): Record<string, number> {
    const out: Record<string, number> = {}
    const put = (prefix: string, fp: Record<string, number> | undefined) => {
      for (const [k, n] of Object.entries(fp ?? {})) if (Number.isFinite(n)) out[prefix + k] = (out[prefix + k] ?? 0) + n
    }
    for (const p of this.runtime.projections) {
      const m = p.engine.modality.slice(p.engine.modality.lastIndexOf('#') + 1).toLowerCase()
      put(`${m}.engine.`, p.engine.footprint())
      put(`${m}.index.`, p.index.footprint())
    }
    put('views.', this.runtime.views.footprint())
    const own = (x: unknown) => (x as { footprint?: () => Record<string, number> }).footprint?.()
    put('runtime.', own(this.runtime))
    put('store.', own(this.runtime.store))
    return out
  }

  /** Offload what retention holds beyond its policies: what was recalled, and at Critical half of what ret:having policies keep. */
  private offload(level: Level, keepOwned = Infinity) {
    for (const s of this.runtime.retention.all()) s.relieve(level === 'critical' ? 0.5 : 0)
    // And owned data no reader needs: fragments of fragmented collections, written first (§9.6).
    void this.runtime.fragments.relieve(level, keepOwned)
  }

  private report(b: NamedNode, x: { level: Level; used: number; wasm: number; heap?: number; triples: number; derived: number }) {
    const f = this.f
    const nn = (iri: string) => f.namedNode(iri)
    const mib = (n: number) => f.literal((Math.round((n / MIB) * 10) / 10).toFixed(1), nn(NS.xsd + 'decimal'))
    const int = (n: number) => f.literal(String(n), nn(NS.xsd + 'integer'))
    const want = new Map<string, Term>([
      [RET + 'level', nn(RET + x.level[0]!.toUpperCase() + x.level.slice(1))],
      [RET + 'usedMiB', mib(x.used)],
      [RET + 'wasmMiB', mib(x.wasm)],
      [RET + 'triples', int(x.triples)],
      [RET + 'derivedTriples', int(x.derived)],
      [RET + 'evicted', int(this.evicted)],
      [RET + 'compactedMiB', mib(this.compacted)],
    ])
    if (x.heap !== undefined) want.set(RET + 'heapMiB', mib(x.heap))
    const live = this.runtime.store.liveBytes?.()
    if (live !== undefined) want.set(RET + 'liveMiB', mib(live))
    const g = nn(RETENTION_GRAPH)
    const store = this.runtime.store
    const add: Quad[] = []
    const remove: Quad[] = []
    for (const [p, o] of want) {
      const key = o.termType + ':' + o.value
      if (this.written.get(p) === key) continue
      remove.push(...store.match(b, nn(p), null, g))
      add.push(f.quad(b, nn(p), o as NamedNode))
      this.written.set(p, key)
    }
    if (add.length || remove.length) this.runtime.write(RETENTION_GRAPH, { add, remove })
  }
}

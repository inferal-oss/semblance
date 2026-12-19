// Graphs loaded when a page needs them (docs/RETENTION.md §6.5, #553). A page rendered beforehand
// names the graphs its first render read (src/server/page-graphs.ts); its client loads those and no
// more. What the visitor goes on to see brings in what it needs, before the page is patched, so it is
// never shown with less than a client with every graph would show:
//
// - another page: the graphs the build's index names for its address (for a page rendered in place,
//   those of the page it follows), or all of them for an address the index does not name;
// - what a view shown is bound to (the term the Reference shows): that value's graphs (boundGraphs);
// - a node shown that reads the whole app without showing what it reads (the command palette lists
//   every command and place): `ret:needs ret:AllGraphs` on it or its class, while it is shown;
// - a node placed that the graphs loaded do not describe (a page's content, a dialog opened, a tab
//   chosen), or an instance of a class they do not state: what the build's index says it needs.
//
// What is loaded stays loaded. A graph's text is fetched in idle time, so taking it in costs a parse
// and the change, in the task of the interaction that needs it.
import type { Quad } from '@rdfjs/types'
import { H, NS, RDF_TYPE } from '../ns.ts'
import type { Runtime } from '../runtime.ts'
import type { GraphStore } from '../store/types.ts'
import { arrive, sliceAddition } from '../slices.ts'
import { indexedNodeGraphs, indexedPageGraphs, indexedSet, type PageGraphsIndex } from './takeover.ts'

/** `ret:needs` (docs/RETENTION.md §6.5): what a node, or each instance of a class, needs while it is shown. */
export const NEEDS = NS.ret + 'needs'
/** Every graph the app can load. */
export const ALL_GRAPHS = NS.ret + 'AllGraphs'
/** `ret:loadAhead` (docs/RETENTION.md §6.5): how far ahead of need graphs come in, on the memory budget. */
export const LOAD_AHEAD = NS.ret + 'loadAhead'

/** How far ahead of need graphs come in (ret:WhenNeeded, ret:Near, ret:Eager). */
export type LoadAhead = 'when-needed' | 'near' | 'eager'

/** The app's ret:loadAhead, on its memory budget ('when-needed' when it states none). */
export function loadAhead(runtime: Runtime): LoadAhead {
  const store = runtime.store
  const f = store.factory
  for (const { subject } of store.match(null, f.namedNode(RDF_TYPE), f.namedNode(NS.ret + 'MemoryBudget'), f.defaultGraph())) {
    const mode = store.match(subject, f.namedNode(LOAD_AHEAD), null)[0]?.object.value
    if (mode === NS.ret + 'Eager') return 'eager'
    if (mode === NS.ret + 'Near') return 'near'
    if (mode) return 'when-needed'
  }
  return 'when-needed'
}

/**
 * The graphs that describe what shown views are bound to (c:bindFrom, c:bindProperty: the term the
 * Reference shows), by the build's index: those of the value and of its classes. A page rendered in
 * place after another (nav:rendersInPlace) needs that page's graphs and these; the build names them
 * on the page, and the client takes them in as the value changes (#714).
 */
export function boundGraphs(index: PageGraphsIndex, store: GraphStore, shown: (node: string) => boolean): string[] {
  const f = store.factory
  const out = new Set<string>()
  for (const b of store.match(null, f.namedNode(NS.c + 'bindFrom'), null)) {
    if (b.object.termType !== 'NamedNode' || !shown(b.subject.value)) continue
    for (const p of store.match(b.subject, f.namedNode(NS.c + 'bindProperty'), null)) {
      if (p.object.termType !== 'NamedNode') continue
      for (const v of store.match(b.object, f.namedNode(p.object.value), null)) {
        if (v.object.termType !== 'NamedNode') continue
        for (const n of indexedNodeGraphs(index, v.object.value) ?? []) out.add(n)
        for (const t of store.match(v.object, f.namedNode(RDF_TYPE), null)) for (const n of indexedNodeGraphs(index, t.object.value) ?? []) out.add(n)
      }
    }
  }
  return [...out]
}

/** A period of time to work in (an idle period, or a task's share). */
export interface Period {
  timeRemaining(): number
}

/** How much takeAhead takes in. */
export interface AheadOptions {
  /** About how many triples, of the first graphs (default: every graph asked for). */
  batch?: number
}

/** How taking graphs in ahead of need is paced. */
export interface AheadPacing {
  /** The next period to read and take graphs in (idle time). */
  period(): Promise<Period>
  /** A task once the browser has had its turn: what a page shown meanwhile needs goes a few slices per task. */
  task?(): Promise<Period>
  /** Patch the page after a change. */
  flush(): void
}

export interface PageGraphsOptions {
  /** Every graph the app can load, by name, in load order. */
  names: readonly string[]
  /** The graphs loaded already (those the first page names). */
  loaded: Iterable<string>
  /** A graph's triples, when its text is at hand; undefined while it is being fetched. */
  read(name: string): Quad[] | undefined
  /** Fetch the texts of graphs (read gives their triples after). */
  fetch(names: readonly string[]): Promise<unknown>
  /** The address of the page shown, as the graph spells it now (Navigation.href, without its query and fragment). */
  path(): string | undefined
  /** The address a page rendered in place is rendered after (Navigation.inPlaceOf), whose graphs it shares. */
  inPlaceOf?(path: string): string | undefined
  /** Whether a node is shown (placed under the app's root, nothing hidden between). */
  shown(node: string): boolean
  /** Graphs were taken in: `later` when it happened outside a patch (their texts were fetched), and the host patches now. */
  arrived?(names: readonly string[], later: boolean): void
}

export class PageGraphs {
  private readonly loaded: Set<string>
  /** The build's index, once fetched; null where there is none (every page then needs every graph). */
  private index: PageGraphsIndex | null | undefined
  /** Nodes placed in a projection since the last settle. */
  private placed = new Set<string>()
  /** Nodes and classes that declare ret:needs, read again whenever graphs arrive. */
  private declared: { node: string; all: boolean }[] | undefined
  private readonly byPath = new Map<string, string[] | undefined>()
  private readonly stated = new Map<string, boolean>()
  private fetching = new Set<string>()
  /** Graphs the host is taking in itself (arriving), and those of them the page shown has wanted meanwhile. */
  private readonly incoming = new Set<string>()
  private readonly wantedIncoming = new Set<string>()
  private stops: (() => void)[] = []
  private runtime: Runtime | undefined

  constructor(private readonly opts: PageGraphsOptions) {
    this.loaded = new Set(opts.loaded)
  }

  /** The graphs loaded so far. */
  get graphs(): ReadonlySet<string> {
    return this.loaded
  }

  /** Whether every graph is loaded. */
  get whole(): boolean {
    return this.opts.names.every((n) => this.loaded.has(n))
  }

  /** The build's index (null: the site has none). Until it is known, only a move to another page needs more: all of it. */
  useIndex(index: PageGraphsIndex | null): void {
    this.index = index
    this.byPath.clear()
    this.bring(true)
  }

  /** Follow the runtime's projections: what they place is checked at the next settle. */
  attach(runtime: Runtime): () => void {
    this.runtime = runtime
    this.stops = runtime.projections.map((p) =>
      p.engine.onChange((d) => {
        for (const q of d.add) if (q.predicate.value === H.hasChild && q.object.termType === 'NamedNode') this.placed.add(q.object.value)
      }),
    )
    return () => {
      for (const s of this.stops) s()
      this.stops = []
      this.runtime = undefined
    }
  }

  /**
   * Take in what the page shown needs now and has not got: call before patching the page. What is at
   * hand is taken in at once, in one change; what is still being fetched comes when it has been
   * (arrived). Returns the graphs taken in now.
   */
  settle(): string[] {
    return this.bring(false)
  }

  private bring(later: boolean): string[] {
    const runtime = this.runtime
    if (!runtime || runtime.ended) return []
    const taken: string[] = []
    // What is taken in may place more (a page's content, then what that content holds).
    for (let round = 0; round < 8; round++) {
      const wanted = this.wanted()
      for (const n of this.incoming) if (wanted.has(n)) this.wantedIncoming.add(n)
      const missing = this.opts.names.filter((n) => !this.loaded.has(n) && !this.incoming.has(n) && wanted.has(n))
      // (Until the index is in, what was placed waits for it.)
      if (this.index !== undefined) this.placed.clear()
      if (!missing.length) break
      const now: string[] = []
      const later: string[] = []
      const quads: Quad[] = []
      for (const n of missing) {
        const q = this.opts.read(n)
        if (q) now.push(n), quads.push(...q)
        else later.push(n)
      }
      if (later.length) this.fetchLater(later)
      if (!now.length) break
      for (const n of now) this.loaded.add(n)
      this.take(runtime, quads)
      taken.push(...now)
    }
    if (taken.length) this.opts.arrived?.(taken, later)
    return taken
  }

  /**
   * The host takes these graphs in itself, over several changes (src/slices.ts arrive): settle leaves
   * them to it, and wantedOf says which of them the page shown needs now. `arrived` once they are in.
   */
  arriving(names: readonly string[]): void {
    for (const n of names) if (!this.loaded.has(n)) this.incoming.add(n)
  }

  /** Of the graphs the host is taking in (arriving), those the page shown has needed since. */
  wantedOf(names: readonly string[]): string[] {
    const wanted = this.wanted()
    return names.filter((n) => this.incoming.has(n) && (wanted.has(n) || this.wantedIncoming.has(n)))
  }

  /** The graphs the host was taking in are in. */
  arrived(names: readonly string[]): void {
    for (const n of names) this.incoming.delete(n), this.wantedIncoming.delete(n), this.loaded.add(n)
    this.declared = undefined
    this.stated.clear()
    this.bring(true)
  }

  /**
   * The graphs, not loaded nor being taken in, that showing `contents` at the address `path` would
   * need: the page's own (the index's for that address; every graph for one it does not name), what
   * the contents need when placed, and every graph for contents that declare ret:needs ret:AllGraphs.
   * Nothing until the build's index is in.
   */
  ahead(contents: Iterable<string>, path: string | undefined): string[] {
    if (!this.index || !this.runtime) return []
    const declared = (this.declared ??= this.declarations())
    const want = new Set<string>(path === undefined ? [] : (this.pathGraphs(path) ?? this.opts.names))
    for (const c of contents) {
      if (declared.some((d) => d.all && d.node === c)) return this.missing()
      for (const n of indexedNodeGraphs(this.index, c) ?? []) want.add(n)
    }
    // (What views are bound to, shown or not: a choice would show some of them.)
    for (const n of boundGraphs(this.index, this.runtime.store, () => true)) want.add(n)
    return this.missing().filter((n) => want.has(n))
  }

  /** The graphs not loaded, nor being taken in. */
  missing(): string[] {
    return this.opts.names.filter((n) => !this.loaded.has(n) && !this.incoming.has(n))
  }

  /**
   * Take graphs in ahead of need (ret:loadAhead), over several changes, none a long task: each
   * period reads as many graphs as fit in it, then the triples go in sliced (src/slices.ts arrive).
   * What the page shown needs of them meanwhile goes in at once. `which` is asked when it starts (after
   * what was asked before it) and again for each batch, so what came in meanwhile is not taken twice.
   * With `batch`, only the first graphs, up to about that many triples: a caller that takes every
   * graph a batch at a time lets what is asked meanwhile (anticipation's) go between its batches, and
   * a click takes in at most the batch in progress. Resolves with the graphs it took in.
   */
  takeAhead(which: () => readonly string[], pace: AheadPacing, opts: AheadOptions = {}): Promise<string[]> {
    const run = async (): Promise<string[]> => {
      const runtime = this.runtime
      if (!runtime || runtime.ended) return []
      const batch = opts.batch ?? Infinity
      const read = new Map<string, Quad[]>()
      let size = 0
      let period: Period | undefined
      for (const n of which()) {
        if (this.loaded.has(n) || this.incoming.has(n)) continue
        // (One graph read per period made the site's every graph take 8.7 s of idle time, against 2.6.)
        if (!period || period.timeRemaining() <= 8) period = await pace.period()
        if (this.loaded.has(n) || this.incoming.has(n)) continue
        // (A graph whose text cannot be fetched is left to settle, which fetches what is needed when it is.)
        if (!this.opts.read(n)) await this.opts.fetch([n]).catch((e) => console.warn('[semblance] could not fetch graphs', [n], e))
        const q = this.opts.read(n)
        if (!q) continue
        read.set(n, q)
        if ((size += q.length) >= batch) break
      }
      const names = which().filter((n) => read.has(n) && !this.loaded.has(n) && !this.incoming.has(n))
      if (!names.length || runtime.ended) return []
      this.arriving(names)
      const tests = new Map<string, (q: Quad) => boolean>()
      const urgent = () => {
        const now = this.wantedOf(names)
        if (!now.length) return false
        const key = now.join(' ')
        if (!tests.has(key)) {
          const quads = new Set(now.flatMap((n) => read.get(n)!))
          tests.set(key, (q) => quads.has(q))
        }
        return tests.get(key)!
      }
      await pace.period()
      await arrive(sliceAddition(names.flatMap((n) => read.get(n)!), 150), { runtime, idle: pace.period, task: pace.task, urgent, flush: pace.flush })
      this.arrived(names)
      this.opts.arrived?.(names, true)
      return names
    }
    const next = this.ahead_.then(run)
    this.ahead_ = next.catch(() => [])
    return next
  }

  /**
   * Every graph not loaded, the likeliest first, a batch at a time (ret:Eager): what is asked
   * meanwhile (anticipation's) goes between batches. While `held` (memory pressure above Normal) the
   * next batch waits, asked again after `wait`. Resolves once every graph is in, or what is left
   * cannot be fetched now, with the graphs it took in. (A batch is about 16,000 triples by default:
   * each batch that goes in has what was evaluated read again, so smaller ones took longer in all;
   * every graph in one batch took 80 s at 4× CPU against 24, with anticipation waiting behind it.)
   */
  async takeEvery(pace: AheadPacing, opts: { batch?: number; held?: () => boolean; wait?: () => Promise<unknown> } = {}): Promise<string[]> {
    const taken: string[] = []
    const wait = opts.wait ?? (() => new Promise((resolve) => setTimeout(resolve, 2000)))
    while (this.runtime && !this.runtime.ended) {
      if (opts.held?.()) {
        await wait()
        continue
      }
      const took = await this.takeAhead(() => this.likeliest(this.missing()), pace, { batch: opts.batch ?? 16000 })
      if (!took.length) break
      taken.push(...took)
    }
    return taken
  }

  /**
   * `names` with the graphs more pages name first (by the build's index), else in load order: what
   * comes ahead of need in batches comes first where it is likeliest to be needed.
   */
  likeliest(names: readonly string[]): string[] {
    const index = this.index
    if (!index) return [...names]
    const counts = new Map<string, number>()
    const bySet = new Map<number, number>()
    for (const i of Object.values(index.pages)) bySet.set(i, (bySet.get(i) ?? 0) + 1)
    for (const [i, times] of bySet) for (const n of indexedSet(index, i) ?? []) counts.set(n, (counts.get(n) ?? 0) + times)
    const at = new Map(names.map((n, i) => [n, i]))
    return [...names].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || at.get(a)! - at.get(b)!)
  }
  /** What takeAhead does now: one taking-in after another. */
  private ahead_: Promise<unknown> = Promise.resolve()

  /** Take in every graph not loaded yet (a page that needs them all, a test). */
  async loadAll(): Promise<string[]> {
    const runtime = this.runtime
    if (!runtime) return []
    const missing = this.opts.names.filter((n) => !this.loaded.has(n))
    await this.opts.fetch(missing)
    const left = missing.filter((n) => !this.loaded.has(n))
    const quads = left.flatMap((n) => this.opts.read(n) ?? [])
    for (const n of left) this.loaded.add(n)
    if (left.length) this.take(runtime, quads)
    return left
  }

  /** The graphs the page needs, of every graph. */
  private wanted(): Set<string> {
    const want = new Set<string>()
    const all = () => new Set(this.opts.names)
    const path = this.opts.path()
    if (path !== undefined) {
      const named = this.pathGraphs(path)
      if (named === undefined) return all()
      for (const n of named) want.add(n)
    }
    for (const d of (this.declared ??= this.declarations())) if (d.all && this.opts.shown(d.node)) return all()
    if (this.index) {
      const store = this.runtime!.store
      const f = store.factory
      for (const n of boundGraphs(this.index, store, this.opts.shown)) want.add(n)
      for (const node of this.placed) {
        for (const n of indexedNodeGraphs(this.index, node) ?? []) want.add(n)
        for (const t of store.match(f.namedNode(node), f.namedNode(RDF_TYPE), null)) {
          const c = t.object.value
          let known = this.stated.get(c)
          if (known === undefined) this.stated.set(c, (known = store.match(t.object, null, null).length > 0))
          if (!known) for (const n of indexedNodeGraphs(this.index, c) ?? []) want.add(n)
        }
      }
    }
    return want
  }

  /** The graphs the page at `path` names, or undefined: it needs all of them. */
  private pathGraphs(path: string): string[] | undefined {
    // Before the index is in, a page's own graphs (those loaded) are what it needs.
    if (this.index === undefined) {
      if (!this.byPath.size) this.byPath.set(path, [...this.loaded])
      return this.byPath.get(path)
    }
    if (this.index === null) return undefined
    if (!this.byPath.has(path)) {
      // A page rendered in place after another: that page's graphs (what it is bound to comes with boundGraphs).
      const after = indexedPageGraphs(this.index, path) === undefined ? this.opts.inPlaceOf?.(path) : undefined
      this.byPath.set(path, indexedPageGraphs(this.index, after !== undefined && after !== path ? after : path))
    }
    return this.byPath.get(path)
  }

  /** The nodes that declare what they need: those with ret:needs, and the instances of classes with it. */
  private declarations(): { node: string; all: boolean }[] {
    const store = this.runtime!.store
    const f = store.factory
    const out: { node: string; all: boolean }[] = []
    for (const q of store.match(null, f.namedNode(NEEDS), null)) {
      const all = q.object.value === ALL_GRAPHS
      const instances = store.match(null, f.namedNode(RDF_TYPE), q.subject)
      if (instances.length) for (const i of instances) out.push({ node: i.subject.value, all })
      else out.push({ node: q.subject.value, all })
    }
    return out
  }

  private take(runtime: Runtime, quads: Quad[]) {
    this.declared = undefined
    this.stated.clear()
    // As a graph that arrives after the first render: what was evaluated before is evaluated again,
    // so the page is the page loaded with them (Runtime.arriving).
    // (While the host takes graphs in itself, its arrival reads everything again at its end.)
    const own = !this.incoming.size
    if (own) runtime.arriving(true)
    runtime.apply({ add: quads, remove: [] })
    if (own) runtime.arriving(false)
  }

  private fetchLater(names: string[]) {
    const fresh = names.filter((n) => !this.fetching.has(n))
    if (!fresh.length) return
    for (const n of fresh) this.fetching.add(n)
    void this.opts.fetch(fresh).then(
      () => {
        for (const n of fresh) this.fetching.delete(n)
        this.bring(true)
      },
      (e) => {
        for (const n of fresh) this.fetching.delete(n)
        console.warn('[semblance] could not fetch graphs', fresh, e)
      },
    )
  }
}

// Graphs loaded when a page needs them (docs/RETENTION.md §6.5, #553). A page rendered beforehand
// names the graphs its first render read (src/server/page-graphs.ts); its client loads those and no
// more. What the visitor goes on to see brings in what it needs, before the page is patched, so it is
// never shown with less than a client with every graph would show:
//
// - another page: the graphs the build's index names for its address, or all of them for an address
//   the index does not name;
// - a node shown that reads the whole app without showing what it reads (the command palette lists
//   every command and place, the Reference every term): `ret:needs ret:AllGraphs` on it or its class,
//   while it is shown;
// - a node placed that the graphs loaded do not describe (a page's content, a dialog opened, a tab
//   chosen), or an instance of a class they do not state: what the build's index says it needs.
//
// What is loaded stays loaded. A graph's text is fetched in idle time, so taking it in costs a parse
// and the change, in the task of the interaction that needs it.
import type { Quad } from '@rdfjs/types'
import { H, NS, RDF_TYPE } from '../ns.ts'
import type { Runtime } from '../runtime.ts'
import { indexedNodeGraphs, indexedPageGraphs, type PageGraphsIndex } from './takeover.ts'

/** `ret:needs` (docs/RETENTION.md §6.5): what a node, or each instance of a class, needs while it is shown. */
export const NEEDS = NS.ret + 'needs'
/** Every graph the app can load. */
export const ALL_GRAPHS = NS.ret + 'AllGraphs'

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
    if (!this.byPath.has(path)) this.byPath.set(path, indexedPageGraphs(this.index, path))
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

import type { Quad } from '@rdfjs/types'
import { type Delta, mint, quadKey } from './rdf.ts'
import { containedError, Engine, type EngineOptions } from './engine/engine.ts'
import { functions as builtinFunctions } from './components/functions.ts'
import { HtmlIndex } from './render/html-index.ts'
import type { SafetyPolicy } from './safety.ts'
import type { GraphStore } from './store/types.ts'
import { EVENTS_GRAPH, FILES_GRAPH, NAV_GRAPH, NETWORK_GRAPH, NS, PERF_GRAPH, PERSIST_GRAPH, RENDERED_GRAPH, RETENTION_GRAPH, SEM } from './ns.ts'
import { Retention } from './retention/offload.ts'
import { Fragments } from './retention/fragments.ts'
import { defaultPages, newRun, type OpenPages } from './pages.ts'
import { docsFunctions } from './layers/docs.ts'
import { persistenceFunctions } from './persistence.ts'
import { retentionFunctions } from './layers/retention.ts'
import { navigationFunctions } from './navigation.ts'
import { privacyFunctions } from './layers/privacy.ts'
import { functions as workbenchFunctions } from './components/workbench.ts'
import { exampleFunctions } from './examples/index.ts'
import { functions as referenceFunctions } from './components/reference.ts'
import { functions as changesFunctions } from './components/changes.ts'
import { VIEW_GRAPH, ViewRuntime } from './view/runtime.ts'
import { viewFunctions } from './view/functions.ts'
import { applyEffective, Consolidation } from './view/input.ts'
import { parseTurtle } from './parse-turtle.ts'

export { parseTurtle }
import { Watchdog } from './engine/watchdog.ts'

/**
 * What a projection renders: `roots` (optional) are the instances it is mounted at; `urlBase` is
 * where relative URLs in what it renders resolve (by default the store's nav:base, see HtmlIndex);
 * `policy` makes it authored content (src/safety.ts): what the policy refuses is not rendered, and
 * is reported through the projection's onError. Read it from a trusted store (authoredPolicy), never
 * from this one. `hidden`: what is placed under an element marked hidden waits until it is shown
 * ('wait', the default), or is rendered all the same ('render': a page read whole, as a document is,
 * its other tabs' panels too; the site's Markdown, scripts/gen-llms.ts).
 */
export type ProjectOptions = EngineOptions & { roots?: string[]; urlBase?: string; policy?: SafetyPolicy; hidden?: 'wait' | 'render' }

/** An engine plus the RDF/HTML view it keeps up to date. */
export interface Projection {
  engine: Engine
  index: HtmlIndex
}

/**
 * One graph, many projections. The runtime owns the store; every projection
 * (one per modality or view) derives its own graph from the same input, and
 * every input change is applied once and propagated to all.
 */
export class Runtime {
  readonly projections: Projection[] = []
  private readonly inputListeners: ((graph: string | undefined, delta: Delta) => void)[] = []
  private readonly warmth = new WeakMap<Engine, (focus: string) => string | undefined>()
  /** Bumped when a sem:warm triple changes; each node's own sem:warm until then. */
  private warmDeclared = 0
  /**
   * Each node's own sem:warm, as idle time asks it, per projection, in two generations: every
   * GENERATION changes of structure (index.visibility) start a new one, which takes from the last what
   * is still asked, so nodes that went do not stay and nodes that stand are not asked of the store again.
   */
  private readonly ownWarmth = new Map<Engine, { now: Map<string, string | undefined>; before: Map<string, string | undefined> }>()
  private readonly refreshListeners: (() => void)[] = []
  private refreshQueued = false
  /** When the next refresh may run: a slow one waits longer, so following never takes over. */
  private refreshAfter = 0

  /**
   * How a refresh waits for the next frame (see refresh()): requestAnimationFrame where there
   * is a page, else a microtask. Hosts and tests may replace it.
   */
  frame: (run: () => void) => void =
    typeof requestAnimationFrame === 'function' ? (run) => void requestAnimationFrame(() => run()) : (run) => queueMicrotask(run)
  /**
   * Following a query never takes more than about this share of the time: after a refresh
   * that took t ms, the next waits at least t / share - t ms more.
   */
  refreshShare = 0.25

  /** Maintained views (docs/IVM.md): stepped once per tick, before the projections. */
  readonly views: ViewRuntime
  /**
   * The turn budget every projection and view of this runtime shares (src/engine/watchdog.ts): a
   * turn over it is suspended, its pending work held until continueStall() or stopStall().
   */
  readonly watchdog = new Watchdog()
  /**
   * Every retained stream's policies, horizon and offloaded history (docs/RETENTION.md): the effects
   * that append to a stream ask it what retires. A host gives it storage (`retention.use`).
   */
  readonly retention: Retention
  /**
   * Fragmented collections (docs/RETENTION.md §9): their members leave memory a fragment at a time and come
   * back when a reader needs them. A host gives them storage (`fragments.use`).
   */
  readonly fragments: Fragments
  /**
   * Where writes about a fragmented collection's members go (the fragments set it while a collection is
   * declared): what of a change to the input graph or a collection's graph applies now as asked; the rest
   * it applies itself, in its collection's graph, now or once its fragment is in memory.
   */
  router?: (graph: string | undefined, delta: Delta) => Delta
  private routing = 0
  /**
   * This page's run: when it started and four random characters. What the page stores under a name
   * of its own (offloaded history, kept files) carries it, so a later page can tell whose it is.
   */
  readonly run = newRun()
  /**
   * Which pages of this browser are open (src/pages.ts): Web Locks in a page, none on a server. The
   * effects that sweep storage mark this page open and leave what another open page may use. A host
   * or a test may give its own before attaching them.
   */
  pages: OpenPages | undefined = defaultPages()
  /** The open transaction: every effective change since it began, by graph and quad (net weight). */
  private tx?: Consolidation

  constructor(readonly store: GraphStore) {
    this.views = new ViewRuntime(store, { graphs: [EVENTS_GRAPH, PERF_GRAPH, PERSIST_GRAPH, NETWORK_GRAPH, NAV_GRAPH, FILES_GRAPH, RENDERED_GRAPH, RETENTION_GRAPH], functions: viewFunctions })
    // References to a leaving member in other graphs (ret:Reference) leave through the runtime, as any change does.
    this.retention = new Retention(store, (d) => void this.write(RETENTION_GRAPH, d), { run: this.run, pages: () => this.pages, loaded: () => this.graphsLoaded }, (graph, d) => void (graph === undefined ? this.apply(d) : this.write(graph, d)))
    this.onEnd(() => this.retention.stop())
    this.fragments = new Fragments(this, { report: (m) => console.warn(`semblance: ${m}`) })
    this.onEnd(() => this.fragments.stop())
    this.fragments.scan()
    // A collection or window declared, or a window moved: the fragments look again.
    const declares = (q: Quad) =>
      q.predicate.value.startsWith(NS.ret) ? FRAGMENT_TERMS.has(q.predicate.value) : q.predicate.value === NS.rdf + 'type' && (q.object.value === NS.ret + 'Fragmented' || q.object.value === NS.ret + 'Window')
    this.onInput((graph, delta) => {
      if (graph === undefined && (delta.add.some(declares) || delta.remove.some(declares))) this.fragments.scan()
    })
    // A reaction asks for offloaded history back (`?stream ret:recall ?n`, Show older): the request is
    // performed, then removed.
    this.onInput((graph, delta) => {
      if (graph !== undefined) return
      for (const q of delta.add) {
        if (q.predicate.value !== NS.ret + 'recall') continue
        const stream = this.retention.get(q.subject.value)
        const done = () => {
          if (!this.ended) this.apply({ add: [], remove: this.store.match(q.subject, q.predicate, null, this.store.factory.defaultGraph()) })
        }
        const n = Number(q.object.value) || 50
        void (stream ? stream.recall(n) : this.fragments.recall(q.subject.value, n)).then(done, done)
      }
    })
    // A window's next expiry: a tick with no input.
    this.views.onTimer = () => {
      this.advance()
      for (const l of this.timerListeners) l()
    }
    // A view maintained while something is shown asks the projections that show it; what the
    // person last showed intent to see (preload) counts as shown, so its views are ready by the click.
    this.views.shown = (component) => this.projections.some((p) => !p.engine.demand || p.engine.demand(component) || this.intended(p, component))
    this.views.watchdog = this.watchdog
    // A query run on request reads what the projection showing it derives, as its result view's rule once did.
    // A followed result set (what a person reads, maintained) writes its rows at the next refresh.
    this.views.onPending = () => this.queueRefresh()
    this.views.derivedFor = (components) => (this.projections.find((p) => components.some((c) => !p.engine.demand || p.engine.demand(c))) ?? this.projections[0])?.engine.graph
  }

  private readonly timerListeners: (() => void)[] = []

  /** Hear about ticks time alone caused (a view's window moved), e.g. to patch the DOM. */
  onTimer(listener: () => void): () => void {
    this.timerListeners.push(listener)
    return () => this.timerListeners.splice(this.timerListeners.indexOf(listener), 1)
  }

  /**
   * Run `fn` as one tick: the changes it applies or writes (to any graph) reach views,
   * projections and input listeners once, as one consolidated change, when it returns.
   * The store itself changes at once, so `fn` reads its own writes. Nested calls join
   * the outer transaction.
   */
  transaction<T>(fn: () => T): T {
    if (this.tx) return fn()
    const tx = (this.tx = new Consolidation())
    let result: T
    try {
      result = fn()
    } catch (e) {
      // Nothing is rolled back: what `fn` changed before it threw is in the store, so it is a tick
      // (views, every projection, every listener) as any change; `fn`'s error is the one thrown.
      this.tx = undefined
      try {
        this.flush(tx)
      } catch {
        // (The tick ran in full; what it threw is secondary to fn's error.)
      }
      throw e
    }
    this.tx = undefined
    this.flush(tx)
    return result
  }

  private disposed = false
  private readonly endListeners: (() => void)[] = []

  private graphHolds = 0
  private graphsArmed = false
  private graphsIn?: () => void
  private graphsDone?: Promise<void>

  /**
   * Hold "every declared graph has loaded" open: a host that loads graphs after start (the rest of a
   * site in idle time, a page's own graph when it is visited) holds it before its first await after
   * making the runtime, and releases it once they are in and their remembered state is restored
   * (Persistence.restoreAdded). A load that fails is never released: nothing waiting on it runs.
   * Returns the release (calling it again does nothing).
   */
  holdGraphs(): () => void {
    this.graphHolds++
    let released = false
    return () => {
      if (released) return
      released = true
      this.graphHolds--
      this.settleGraphs()
    }
  }

  /**
   * Resolves once every graph the app declares has loaded: no hold is open (holdGraphs), and no
   * sooner than a task after it was first asked for, so a host holding in the task that made the
   * runtime is waited for. What sweeps storage of what nothing declares any more (remembered state,
   * kept files, offloaded history) waits for it: a graph loaded later may declare what is stored.
   */
  get graphsLoaded(): Promise<void> {
    if (!this.graphsDone) {
      this.graphsDone = new Promise<void>((resolve) => (this.graphsIn = resolve))
      setTimeout(() => {
        this.graphsArmed = true
        this.settleGraphs()
      }, 0)
    }
    return this.graphsDone
  }

  private settleGraphs() {
    if (!this.graphsArmed || this.graphHolds > 0 || !this.graphsIn) return
    this.graphsIn()
    this.graphsIn = undefined
  }

  /** Whether the runtime has ended (end, dispose): it no longer ticks, applies or writes. */
  get ended(): boolean {
    return this.disposed
  }

  /**
   * Hear once that the runtime ends, before its store is released: host effects that follow it
   * (persistence's delayed write, a pending report) finish what they can and stop. Returns a
   * function that stops listening.
   */
  onEnd(listener: () => void): () => void {
    this.endListeners.push(listener)
    return () => {
      const i = this.endListeners.indexOf(listener)
      if (i >= 0) this.endListeners.splice(i, 1)
    }
  }

  /**
   * End the runtime but keep its store: the effects that follow it stop (onEnd), its views'
   * timers are cancelled, and no tick, refresh, change or event touches the store afterwards.
   */
  end(): void {
    if (this.disposed) return
    for (const l of this.endListeners.splice(0)) l()
    this.disposed = true
    this.views.dispose()
  }

  /**
   * Let the runtime and its store go: it ends (end), and the store releases what it holds
   * outside the JavaScript heap (GraphStore.dispose).
   */
  dispose(): void {
    if (this.disposed) return
    this.end()
    this.store.dispose?.()
  }

  /** A tick with no input change: time passed (windows of maintained views expire). */
  advance(): void {
    this.tick(new Map(), { add: [], remove: [] })
  }

  private changed(graph: string | undefined, effective: Delta) {
    if (!effective.add.length && !effective.remove.length) return
    // Outside a transaction a change is its own tick, exactly as applied.
    if (!this.tx) return this.tick(new Map([[graph, effective]]), effective)
    this.tx.add(graph, effective)
  }


  /** A transaction's changes, consolidated: a triple added and removed again is no change. */
  private flush(tx: Consolidation) {
    const { byGraph, all } = tx.result()
    if (all.add.length || all.remove.length) this.tick(byGraph, all)
  }

  /** One tick: views first, so the projections see their outputs in the same tick; then projections; then listeners. */
  private tick(byGraph: Map<string | undefined, Delta>, input: Delta) {
    this.watchdog.turn(() => this.tickWatched(byGraph, input))
  }

  private tickWatched(byGraph: Map<string | undefined, Delta>, input: Delta) {
    if (this.disposed) return
    if (this.isArriving) this.arrived = true
    const views = this.views.tick(input)
    const all = views.add.length || views.remove.length ? { add: [...input.add, ...views.add], remove: [...input.remove, ...views.remove] } : input
    if (!all.add.length && !all.remove.length) return
    if (all.add.some(declaresWarmth) || all.remove.some(declaresWarmth)) this.warmDeclared++
    // The change is in the store: every projection takes it in and every listener hears it (storage,
    // the address, the scheduler), whatever one of them throws; the first error is thrown at the end.
    const failures = new Failures()
    failures.run(() => this.step(all))
    failures.run(() => this.resumeViews())
    for (const [graph, d] of byGraph) for (const l of this.inputListeners) failures.run(() => l(graph, d))
    failures.throw()
  }

  /**
   * Every projection takes in a change, whatever one of them throws: the first error is thrown once
   * all have. A projection whose engine did not contain its error (an error outside a rule's
   * evaluation: Engine.evaluateGuarded contains those) may hold work it lost: what it shows is
   * derived again, the shown part in idle time (Engine.reread).
   */
  private step(d: Delta) {
    const failures = new Failures()
    for (const p of this.projections) {
      failures.run(
        () => (p.engine.process(d), settle(p)),
        (e) => {
          if (containedError(e)) return
          try {
            p.engine.reread()
            settle(p)
          } catch {
            // (Already failing: its first error is the one thrown.)
          }
        },
      )
    }
    failures.throw()
  }

  /**
   * Views suspended while their components were hidden, shown now: rebuilt, and projected; then the
   * rounds of views that read what rules derive. Given a deadline (idle time), a view at a time
   * until it passes. Returns whether any was rebuilt, or some are left to rebuild.
   */
  private resumeViews(until?: number): boolean {
    const resumed = this.views.resume(until)
    const any = resumed.add.length > 0 || resumed.remove.length > 0
    const failures = new Failures()
    if (any) failures.run(() => this.step(resumed))
    failures.run(() => this.rounds())
    failures.throw()
    return any || this.views.resumeLeft
  }

  /** What the first projection derived that a view reads (iv:reads <rendering>), since the last round: quad -> net weight. */
  private derived = new Map<string, { q: Quad; w: number }>()

  private collectDerived(d: Delta) {
    for (const [w, qs] of [[-1, d.remove], [1, d.add]] as const) {
      for (const q of qs) {
        if (!this.views.readsDerived(q)) continue
        const k = quadKey(q)
        const e = this.derived.get(k)
        if (e) e.w += w
        else this.derived.set(k, { q, w })
      }
    }
  }

  /**
   * Rounds after the projections: the views that read what a rendering derives step with what the
   * first projection derived, and the projections take their change, until nothing more changes - as
   * many rounds as the longest chain of views over rules over views (a sheet's formulas over
   * formulas). A cycle in the data (two formulas reading each other) stops after MAX_ROUNDS.
   */
  private rounds() {
    for (let i = 0; this.derived.size; i++) {
      if (i === MAX_ROUNDS) {
        console.warn(`Views that read what rules derive did not settle after ${MAX_ROUNDS} rounds (a cycle in the data?): ${[...this.derived.values()].slice(0, 3).map((e) => quadKey(e.q)).join('; ')}`)
        this.derived.clear()
        return
      }
      const d: Delta = { add: [], remove: [] }
      for (const { q, w } of this.derived.values()) if (w) (w > 0 ? d.add : d.remove).push(q)
      this.derived.clear()
      if (!d.add.length && !d.remove.length) return
      const v = this.views.tick(d)
      if (v.add.length || v.remove.length) this.step(v)
    }
  }

  /** Hear about every refresh (after the projections are updated): the host flushes its renderers. */
  onRefresh(listener: () => void): () => void {
    this.refreshListeners.push(listener)
    return () => this.refreshListeners.splice(this.refreshListeners.indexOf(listener), 1)
  }

  /**
   * Re-run the views whose followed queries read what changed since the last refresh (see
   * Engine.refresh), in every projection. The host calls it at the next frame by itself
   * (`frame`); call it to refresh now. Returns whether anything was re-run.
   */
  refresh(): boolean {
    return this.watchdog.turn(() => this.refreshWatched())
  }

  private refreshWatched(): boolean {
    if (this.disposed) return false
    const t = performance.now()
    let any = false
    const rows = this.views.flushPending()
    if (rows.add.length || rows.remove.length) {
      this.step(rows)
      any = true
    }
    for (const p of this.projections) if (p.engine.refresh()) settle(p), (any = true)
    this.rounds()
    if (!any) return false
    const took = performance.now() - t
    this.refreshAfter = performance.now() + took * (1 / this.refreshShare - 1)
    for (const l of this.refreshListeners) l()
    return true
  }

  /** At most one refresh waits at a time: everything that changes before it runs is in it. */
  private queueRefresh() {
    if (this.refreshQueued) return
    this.refreshQueued = true
    const go = () => {
      const wait = this.refreshAfter - performance.now()
      if (wait > 1) return void setTimeout(() => this.frame(go), wait)
      this.refreshQueued = false
      this.refresh()
    }
    this.frame(go)
  }

  /**
   * Hear about every effective change to the input graphs (`graph` undefined = the
   * default graph): host effects such as persistence follow the input this way.
   */
  onInput(listener: (graph: string | undefined, delta: Delta) => void): () => void {
    this.inputListeners.push(listener)
    return () => this.inputListeners.splice(this.inputListeners.indexOf(listener), 1)
  }

  /**
   * Where the app is served from (nav:base, setBase in src/navigation.ts): relative URLs in its data
   * resolve there, whatever the page's own path. Absent (an app in one document): they are as given.
   */
  urlBase(): string | undefined {
    const f = this.store.factory
    const b = this.store.match(null, f.namedNode(NS.nav + 'base'), null, f.defaultGraph())[0]?.object.value
    return b === undefined ? undefined : b.endsWith('/') ? b : b + '/'
  }

  /**
   * `roots` (optional) are the instances this projection is mounted at: only
   * what is shown under them is evaluated (see Engine.demand); the rest waits.
   */
  /** Sizes of the runtime's own caches and projections, for leak checks. */
  footprint(): Record<string, number> {
    let ownWarmth = 0
    for (const m of this.ownWarmth.values()) ownWarmth += m.now.size + m.before.size
    return { ownWarmth, projections: this.projections.length }
  }

  /**
   * Let a projection go (not the first: the views read what it derives): it is no longer stepped,
   * and its engine drops what it derived and kept.
   */
  unproject(p: Projection): void {
    const i = this.projections.indexOf(p)
    if (i <= 0) return
    this.projections.splice(i, 1)
    this.warmth.delete(p.engine)
    this.ownWarmth.delete(p.engine)
    p.engine.dispose()
  }

  project(opts: ProjectOptions, onError?: (e: Error) => void): Projection {
    // Views start with the first projection (whose rule preference they share), before it reads the store.
    if (!this.views.isStarted) this.views.start(opts.prefer)
    // Authored content brings its own rules: its policy's work budgets bind every turn of this
    // runtime (the tightest of them, when several projections have one).
    const p = opts.policy
    if (p) {
      if (p.budgetMs !== undefined) this.watchdog.budgetMs = Math.min(this.watchdog.budgetMs, p.budgetMs)
      if (p.maxEvaluations !== undefined) this.watchdog.maxEvaluations = Math.min(this.watchdog.maxEvaluations, p.maxEvaluations)
    }
    return this.watchdog.turn(() => this.projectWatched(opts, onError))
  }

  private projectWatched(opts: ProjectOptions, onError?: (e: Error) => void): Projection {
    const name = opts.name ?? 'main'
    const engine = new Engine(this.store, {
      inputGraphs: [EVENTS_GRAPH, PERF_GRAPH, PERSIST_GRAPH, NETWORK_GRAPH, NAV_GRAPH, FILES_GRAPH, RENDERED_GRAPH, RETENTION_GRAPH, VIEW_GRAPH],
      // A rule maintained as a view (iv:strategy iv:Incremental): one hosted view per rule and projection.
      maintain: (rule, query) => this.views.hostRule(mint(rule.iri, 'view-' + name), query),
      ...opts,
      functions: { ...builtinFunctions, ...docsFunctions, ...persistenceFunctions, ...retentionFunctions, ...navigationFunctions, ...workbenchFunctions, ...referenceFunctions, ...changesFunctions, ...privacyFunctions, ...exampleFunctions, ...opts.functions },
    })
    const index = new HtmlIndex(onError, opts.urlBase ?? this.urlBase(), opts.policy)
    engine.watchdog = this.watchdog
    if (opts.policy?.maxDerived !== undefined) engine.maxDerived = opts.policy.maxDerived
    engine.trustedRules = opts.policy?.trustedRules
    engine.onChange((d) => index.apply(d))
    // A view that reads what rules derive (iv:reads <rendering>) reads the first projection's.
    if (!this.projections.length) {
      this.views.derivedGraph = engine.graph
      engine.onChange((d) => this.collectDerived(d))
    }
    // A whole reader of a fragmented collection waits while some of it is out of memory (src/retention/fragments.ts).
    engine.waits = (rule) => this.fragments.ruleWaits(rule)
    this.fragments.engines.add(engine)
    engine.onStale = () => this.queueRefresh()
    if (opts.roots) {
      const roots = new Set(opts.roots)
      // Whether a focus is shown is asked for every parked pair on every check; the answer holds
      // until something that decides visibility changes (index.visibility), so it is kept until then.
      let epoch = -1
      let shown = new Map<string, boolean>()
      // sem:afterPaint: what declares it and was not shown at the last paint waits for that paint.
      const paint = { painted: new Set<string>(), waiting: new Set<string>(), epoch: -1 }
      const f = this.store.factory
      const declaring = () => this.store.match(null, f.namedNode(SEM.afterPaint), null).filter((q) => q.object.value === 'true').map((q) => q.subject.value)
      const waits = (focus: string) => paint.waiting.size > 0 && index.nearest(focus, (key) => (paint.waiting.has(key) ? true : paint.painted.has(key) ? false : undefined)) === true
      engine.demand = (focus) => {
        if (epoch !== index.visibility || paint.epoch !== this.paints) {
          ;(epoch = index.visibility), (paint.epoch = this.paints), (shown = new Map())
          paint.waiting = this.paintFirst ? new Set(declaring().filter((n) => !paint.painted.has(n) && index.isShown(n, roots))) : new Set()
        }
        let v = shown.get(focus)
        if (v === undefined) shown.set(focus, (v = (opts.hidden === 'render' ? index.isPlaced(focus, roots) : index.isShown(focus, roots)) && !waits(focus)))
        return v
      }
      this.painters.push(() => {
        // What declares it and is shown now has been painted; what is no longer shown waits again.
        let more = false
        const now = new Set(this.paintFirst ? declaring().filter((n) => index.isShown(n, roots)) : [])
        for (const n of paint.painted) if (!now.has(n)) paint.painted.delete(n)
        for (const n of now) if (!paint.painted.has(n)) paint.painted.add(n), (more = true)
        return more
      })
      // Idle time warms only what an ancestor declares sem:warm sem:Eager (default: lazy).
      const warm = f.namedNode(SEM.warm)
      // Idle time asks it of every focus with parked work, every slice. The nearest warmth is
      // remembered until the projection's structure (index.visibility) changes; each node's own
      // until a sem:warm triple does, kept over a change of structure while it is still asked
      // (forgetting it there had idle time ask the store again for every ancestor of every focus
      // after each page it prepared: anticipation a third slower, #546).
      let structure = -1
      let changes = 0
      let declared = -1
      let nearest = new Map<string, string | undefined>()
      const ownWarmth = { now: new Map<string, string | undefined>(), before: new Map<string, string | undefined>() }
      this.ownWarmth.set(engine, ownWarmth)
      const own = (key: string) => {
        if (key.includes(' ')) return undefined
        const { now, before } = ownWarmth
        if (now.has(key)) return now.get(key)
        const v = before.has(key) ? before.get(key) : this.store.match(f.namedNode(key), warm, null)[0]?.object.value
        now.set(key, v)
        return v
      }
      const warmth = (focus: string) => {
        if (declared !== this.warmDeclared) (declared = this.warmDeclared), (structure = -1), ownWarmth.now.clear(), ownWarmth.before.clear()
        if (structure !== index.visibility) {
          structure = index.visibility
          nearest = new Map()
          if (++changes % GENERATION === 0) (ownWarmth.before = ownWarmth.now), (ownWarmth.now = new Map())
        }
        if (nearest.has(focus)) return nearest.get(focus)
        const v = index.nearest(focus, own)
        nearest.set(focus, v)
        return v
      }
      engine.warmable = (focus) => warmth(focus) === SEM.Eager
      this.warmth.set(engine, warmth)
    }
    engine.start()
    const p: Projection = { engine, index }
    settle(p)
    this.projections.push(p)
    this.resumeViews()
    return p
  }

  /**
   * Change a named input graph (the change log, performance observations...)
   * and update the projections that read it.
   */
  write(graph: string, delta: Delta): Delta {
    if (this.disposed) return { add: [], remove: [] }
    if (this.router && !this.routing && delta !== EMPTY) return this.routed(graph, delta)
    return this.commitInput(graph, delta)
  }

  /** A change to an input graph (undefined: the default graph) made, and every projection told. */
  private commitInput(graph: string | undefined, delta: Delta): Delta {
    const effective = applyEffective(this.store, graph, delta)
    this.changed(graph, effective)
    return effective
  }


  /** Append to (or retire from) the change log. Callers write complete, immutable members. */
  log(delta: Delta): void {
    this.write(EVENTS_GRAPH, delta)
  }

  /**
   * The graphs that arrive after start have arrived (arriving does this): what was evaluated before
   * them is due again, in warm() (see Engine.reread), and the views that followed none of it.
   */
  reread(): void {
    if (this.disposed) return
    this.views.reread()
    this.advance()
    for (const p of this.projections) p.engine.reread(), settle(p)
    this.resumeViews()
  }

  /**
   * Memory pressure (src/retention/pressure.ts): above normal, idle time evaluates no hidden work ahead
   * of time (what eviction released stays released until it is shown).
   */
  pressure: 'normal' | 'elevated' | 'critical' = 'normal'

  /**
   * sem:afterPaint (ontology/core.ttl): a component that declares it waits, when a change shows it,
   * until the page has been patched and painted without it. Off unless a host that paints asks for
   * it; it then calls painted() after each patch, and afterPaint() once the browser has painted.
   */
  paintFirst = false
  private paints = 0
  private painters: (() => boolean)[] = []

  /**
   * After a patch: what declares sem:afterPaint and is shown has now been painted (without its
   * content, if it waited). Whether any waited: then call afterPaint() after the browser paints.
   */
  painted(): boolean {
    let any = false
    for (const p of this.painters) any = p() || any
    if (any) this.paints++
    return any
  }

  /** Once the browser has painted: what waited for it is evaluated. Patch the page after. */
  afterPaint(): void {
    if (this.disposed) return
    for (const p of this.projections) seenVisibility.delete(p), settle(p)
    this.resumeViews()
  }

  /**
   * Release the derived state of what is hidden (Engine.evict), in every projection, until about
   * `limit` derived triples are gone: what is sem:warm sem:Eager stays. Returns how many went.
   */
  evict(limit = Infinity): number {
    let freed = 0
    for (const p of this.projections) {
      const warmth = this.warmth.get(p.engine)
      freed += p.engine.evict(limit - freed, (focus) => warmth?.(focus) === SEM.Eager)
      settle(p)
    }
    return freed
  }

  /** Spend up to `budgetMs` evaluating hidden work (see Engine.warm). Returns whether work remains. */
  warm(budgetMs: number): boolean {
    const until = performance.now() + budgetMs
    let more = false
    const share = this.pressure === 'normal' ? budgetMs / Math.max(1, this.projections.length) : 0
    for (const p of this.projections) {
      if (share > 0) more = p.engine.warm(share) || more
      settle(p)
    }
    // (A view at a time once the budget is spent: rebuilding several hidden views is a long task.)
    this.resumeViews(until)
    more = this.views.resumeLeft || more
    // Figures of the views that publish them (iv:measured): a write to the views graph.
    const figures = this.views.figures()
    if (figures.add.length || figures.remove.length) this.write(VIEW_GRAPH, figures)
    // What time is left goes to the store's own upkeep (e.g. compaction, compiling queries); at
    // least a millisecond, so that warming which overruns its slices does not starve it.
    const left = Math.max(1, until - performance.now())
    more = (this.store.maintain?.(left) ?? false) || more
    return more
  }

  /**
   * Evaluate, for up to `budgetMs`, the parked work under the given components - what
   * the person shows intent to see (see sem:OnIntent) - where their warmth allows it
   * (on intent or eager). Returns whether work remains.
   */
  preload(contents: ReadonlySet<string>, budgetMs: number, opts: { anticipated?: boolean | string } = {}): boolean {
    // What idle time anticipates (sem:anticipates) is kept, so its views stay maintained, until what
    // anticipated it forgets it (sem:anticipatesNear: out of reach); what the person points at
    // replaces what they pointed at before.
    if (opts.anticipated !== undefined && opts.anticipated !== false) {
      const owner = opts.anticipated === true ? '' : opts.anticipated
      let own = this.anticipatedBy.get(owner)
      if (!own) this.anticipatedBy.set(owner, (own = new Set()))
      for (const c of contents) own.add(c), this.anticipated.add(c)
    } else this.intent = contents
    this.intentShown.clear()
    const until = performance.now() + budgetMs
    let more = false
    for (const p of this.projections) {
      const warmth = this.warmth.get(p.engine)
      if (!warmth) continue
      const allowed = (focus: string) => {
        const w = warmth(focus)
        return (w === SEM.OnIntent || w === SEM.Eager) && this.intended(p, focus)
      }
      more = p.engine.warm(budgetMs / this.projections.length, 4, allowed) || more
      settle(p)
    }
    // Views suspended while hidden (iv:whileShown) whose components this built: rebuilt (a view at
    // a time once the budget is spent), and what they project is evaluated in the next slice.
    return this.resumeViews(until) || more
  }

  /** The contents of the last preload: what the person last showed intent to see. */
  private intent?: ReadonlySet<string>
  /** The contents idle time prepared ahead of any intent (sem:anticipates): all of anticipatedBy's. */
  private readonly anticipated = new Set<string>()
  /** Those contents by what anticipated them (a control; '' for preload's `anticipated: true`). */
  private readonly anticipatedBy = new Map<string, Set<string>>()

  /**
   * What `owner` anticipated (preload's `anticipated`), but for `keep`, is no longer kept: its
   * views stop being maintained while hidden, and idle time no longer evaluates under it
   * (sem:anticipatesNear, when the choice moves). What it evaluated stays, as anything hidden
   * does, until it changes.
   */
  forgetAnticipated(owner: string, keep?: ReadonlySet<string>): void {
    const own = this.anticipatedBy.get(owner)
    if (!own) return
    const before = own.size
    for (const c of own) if (!keep?.has(c)) own.delete(c)
    if (own.size === before) return
    if (!own.size) this.anticipatedBy.delete(owner)
    this.anticipated.clear()
    for (const own of this.anticipatedBy.values()) for (const c of own) this.anticipated.add(c)
    this.intentShown.clear()
  }

  /** Whether a component is shown in some projection (demanded, or a projection evaluates everything). */
  shows(focus: string): boolean {
    return this.projections.some((p) => !p.engine.demand || p.engine.demand(focus))
  }
  /** intended() per projection and focus, until the projection's structure or the contents change. */
  private readonly intentShown = new Map<Projection, { epoch: number; shown: Map<string, boolean> }>()

  /**
   * Whether a focus would be shown were what the person last showed intent to see shown, or what
   * idle time anticipated: under those contents, and not hidden below them (an inner switch's
   * other cases are not what a click would show).
   */
  private intended(p: Projection, focus: string): boolean {
    const intent = this.intent
    if (!intent?.size && !this.anticipated.size) return false
    let memo = this.intentShown.get(p)
    if (!memo || memo.epoch !== p.index.visibility) this.intentShown.set(p, (memo = { epoch: p.index.visibility, shown: new Map() }))
    let v = memo.shown.get(focus)
    if (v === undefined) memo.shown.set(focus, (v = (!!intent?.size && p.index.shownUnder(focus, intent)) || (this.anticipated.size > 0 && p.index.shownUnder(focus, this.anticipated))))
    return v
  }

  // --- stalls (src/engine/watchdog.ts) ---------------------------------------------------------------

  /** (rule, focus) pairs a suspended turn holds, in every projection. */
  get held(): number {
    return this.watchdog.held
  }

  /** Pairs a stopped stall left out of date, in every projection. */
  get stopped(): number {
    let n = 0
    for (const p of this.projections) n += p.engine.stoppedCount
    return n
  }

  /**
   * Continue a stall for one slice of at most `sliceMs` (the host yields between slices, so the
   * page stays responsive and shows progress). Continued to the end, the result is the same as a
   * turn that was never suspended. Returns whether work is still held.
   */
  continueStall(sliceMs = 50): boolean {
    if (this.disposed) return false
    const more = this.watchdog.turn(
      () => {
        let more = false
        for (const p of this.projections) {
          if (p.engine.heldCount) more = p.engine.continueHeld() || more
          settle(p)
        }
        this.resumeViews()
        return more || this.watchdog.held > 0
      },
      undefined,
      sliceMs,
    )
    if (!more) this.watchdog.resolve()
    for (const l of this.refreshListeners) l()
    return more
  }

  /**
   * Stop a stall: its held work is dropped (Engine.stopHeld). Every derived triple still comes
   * from a complete evaluation; the pairs not evaluated keep their output from before the stall
   * and are counted as stopped (out of date) until their input changes or retryStopped(). Input,
   * views and the change log are not rolled back: what the stalled turn applied stays applied.
   * Returns how many pairs are out of date.
   */
  stopStall(): number {
    if (this.disposed) return 0
    for (const p of this.projections) if (p.engine.heldCount) p.engine.stopHeld()
    this.watchdog.resolve()
    for (const l of this.refreshListeners) l()
    return this.stopped
  }

  /** Evaluate what a stopped stall left out of date, as a turn of its own (it may stall again). */
  retryStopped(): void {
    if (this.disposed) return
    this.watchdog.turn(() => {
      for (const p of this.projections) p.engine.retryStopped(), settle(p)
      this.rounds()
    })
    for (const l of this.refreshListeners) l()
  }

  /**
   * Load a Turtle graph into the input (the default graph) after start, as one change: the rules
   * and renderings it defines join every projection's engine and are evaluated for the foci
   * already shown, its reactions join the bus, as if it had been loaded before start.
   */
  load(turtle: string): Delta {
    return this.apply({ add: parseTurtle(turtle, this.store.factory), remove: [] })
  }

  /**
   * An addition is arriving in slices (sliceAddition), from before its first to after its last. Each
   * slice is taken in as a change of its own (what reads over the whole graph, sem:watchesManyValued,
   * hears the nodes each slice brings, so a text's translations are picked as they arrive, #589). A
   * change applied meanwhile is taken in as usual. What was evaluated before it arrived is evaluated
   * again, in idle time (reread).
   */
  arriving(on: boolean): void {
    this.isArriving = on
    if (on) return
    this.watchdog.turn(() => {
      for (const p of this.projections) p.engine.process({ add: [], remove: [] }), settle(p)
      this.resumeViews()
    })
    if (this.arrived) this.reread()
    this.arrived = false
  }
  private isArriving = false
  private arrived = false

  /** Run `fn` past the router: its writes apply as they are asked (the fragments' own). */
  direct<T>(fn: () => T): T {
    this.routing++
    try {
      return fn()
    } finally {
      this.routing--
    }
  }

  /**
   * A change the router sees first: what it leaves applies as asked, in one tick with what it routed. The
   * rest is committed here, not through apply or write again: one change asked is one call of either (#694).
   */
  private routed(graph: string | undefined, delta: Delta): Delta {
    return this.transaction(() => {
      const rest = this.direct(() => this.router!(graph, delta))
      if (!rest.add.length && !rest.remove.length) return EMPTY
      return this.direct(() => this.commitInput(graph, rest))
    })
  }

  /** Apply a change to the input graph (default graph) and update every projection. */
  apply(delta: Delta): Delta {
    if (this.disposed) return { add: [], remove: [] }
    if (this.router && !this.routing) return this.routed(undefined, delta)
    return this.commitInput(undefined, delta)
  }

}

/**
 * Newly shown components render, which may show more: repeat until nothing new
 * is demanded. Parked work is only re-checked when visibility changed, so the
 * cost of a change does not grow with how much of the app is hidden.
 */
const seenVisibility = new WeakMap<Projection, number>()
function settle(p: Projection) {
  for (let i = 0; i < 64; i++) {
    if (seenVisibility.get(p) === p.index.visibility) return
    seenVisibility.set(p, p.index.visibility)
    if (!p.engine.resume()) return
  }
}

/** Run several steps whatever one throws, and throw the first error once all have run. */
class Failures {
  private first?: { error: unknown }
  run(fn: () => void, failed?: (e: unknown) => void) {
    try {
      fn()
    } catch (e) {
      this.first ??= { error: e }
      failed?.(e)
    }
  }
  throw() {
    if (this.first) throw this.first.error
  }
}

/** At most this many rounds of views over rules per turn (Runtime.rounds). */
const MAX_ROUNDS = 64

/** Changes of structure per generation of Runtime.ownWarmth. */
const GENERATION = 32
const declaresWarmth = (q: Quad) => q.predicate.value === SEM.warm

const EMPTY: Delta = { add: [], remove: [] }
/** The retention terms whose change makes the fragments look at the graph again. */
const FRAGMENT_TERMS = new Set(['graph', 'fragmentBy', 'fragmentTriples', 'follows', 'summary', 'bestEffort', 'over', 'size', 'endsAt'].map((t) => NS.ret + t))

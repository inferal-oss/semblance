// Maintained views (docs/IVM.md): queries whose results are kept up to date from the changes
// to their inputs, one tick per transaction of the Runtime. A view's partitions (LDES members,
// rows of a collection, cells...) are evaluated on the store and cached; a changed triple
// reaches the partitions it can affect through the query's own patterns (deps.ts); above them,
// DISTINCT, GROUP BY and top-k are incremental (plan.ts). A view the compiler cannot maintain
// is recomputed from scratch when its inputs change, and says so (iv:fallback).
import type { NamedNode, Quad, Term } from '@rdfjs/types'
import { md5 } from '../components/data.ts'
import { auditQuery, createContext, type RuleContext } from '../engine/context.ts'
import { NS, PROV, RDF_FIRST, RDF_NIL, RDF_REST, RDF_TYPE, RDFS_SUBCLASS, SEM } from '../ns.ts'
import { prefixesFor } from '../prefixes.ts'
import { type Delta, mint, owningFocus, parseDuration, quadKey, termKey } from '../rdf.ts'
import type { GraphStore, MatchPattern } from '../store/types.ts'
import { accSize, accumulate, compareTerms, type Group, newGroup, result } from './aggregate.ts'
import { compiler, keyString, prefixMap, sparqlTerm, TREE_MEMBER } from './compile.ts'
import { Dependencies, type Lookup, type Pat, type Pos } from './deps.ts'
import { indexRemoved, probeLookup } from './lookup.ts'
import { parseQuery } from './sparql.ts'
import { OrderedMultiset } from './ordered.ts'
import type { FnView, MaintainedPlan, Part, Post, ViewCompiler, ViewPlan, ViewSource, WindowSource } from './plan.ts'
import { WindowState } from './window.ts'
import type { Node, Triple } from './sparql.ts'
import { NUMERIC, Terms } from './terms.ts'
import { decimalText, exactValue } from './exact.ts'
import { ResultSetWriter, resultSetQuads, runQuery, type RunResult } from './runs.ts'
import { resultColumns } from '../sparql-forms.ts'
import { type Filed, StepQueue, ViewIndex } from './reach.ts'
import { ZSet } from './zset.ts'

export const IV = 'https://semblance.dev/ns/view#'
/** The W3C result-set vocabulary: how a materialized SELECT view writes its rows. */
export const RS = 'http://www.w3.org/2001/sw/DataAccess/tests/result-set#'
/** Where materialized views keep their output, their plans and their figures. */
export const VIEW_GRAPH = 'urn:semblance:views'

export interface ViewClock {
  now(): number
  /** Run `fn` at clock time `at`; returns a cancel function. */
  schedule(at: number, fn: () => void): () => void
}

/** The wall clock. Timers only where there is a page to update (browsers); elsewhere expiry waits for the next tick. */
export const systemClock = (): ViewClock => ({
  now: () => Date.now(),
  schedule(at, fn) {
    if (typeof requestAnimationFrame === 'undefined') return () => {}
    const t = setTimeout(fn, Math.max(0, at - Date.now()))
    return () => clearTimeout(t)
  },
})

/** A clock tests move by hand. */
export class ManualClock implements ViewClock {
  private pending: { at: number; fn: () => void }[] = []
  constructor(public t = Date.parse('2026-01-01T00:00:00Z')) {}
  now = () => this.t
  schedule(at: number, fn: () => void) {
    const p = { at, fn }
    this.pending.push(p)
    return () => (this.pending = this.pending.filter((x) => x !== p))
  }
  advance(ms: number): void {
    this.t += ms
    for (const p of this.pending.filter((x) => x.at <= this.t)) {
      this.pending = this.pending.filter((x) => x !== p)
      p.fn()
    }
  }
}

export interface ViewFigures {
  ticks: number
  /** Rows processed: partition rows entering or leaving, groups updated, output rows. */
  rowsIn: number
  rowsOut: number
  ms: number
  /** The last tick that did work for this view. */
  lastRows: number
  lastMs: number
  /** Partitions evaluated (in all), and ticks a change reached every partition (a rebuild). */
  partitions: number
  rebuilds: number
}

/** Totals over every view (the status bar and the cost tests read these). */
export interface ViewTotals {
  ticks: number
  rowsIn: number
  /** Rows of operator state now held. */
  state: number
  ms: number
  /** Partitions evaluated, and rebuilds (a change reaching every partition). */
  partitions: number
  rebuilds: number
  /** Views a tick visited (stepped, or found its change did not reach them): only those its change reaches, however many there are. */
  steps: number
}

export interface ViewDelta {
  /** SELECT views: rows that appeared (+) or went (-). */
  rows?: ZSet<Map<string, Term>>
  /** CONSTRUCT views (and materialized SELECTs, their rs: rows): their own output's change. */
  quads?: ZSet<Quad>
}

/** A rule maintained as a view (ViewRuntime.hostRule). */
export interface RuleView {
  view: ViewHandle
  /** A focus's output now. */
  quads(focus: string): Quad[]
  /** Hear which foci's output changed (once per tick that changed any). */
  onChange(fn: (foci: Set<string>) => void): () => void
  dispose(): void
}

/** A view's change over several ticks, consolidated (ViewHandle.since): rows and triples both. */
export interface ViewChange {
  /** The runtime's tick it brings a reader up to. */
  tick: number
  rows: ZSet<Map<string, Term>>
  quads: ZSet<Quad>
}

export interface ViewHandle {
  readonly iri: string
  /** Maintained incrementally, recomputed from scratch when an input changes, or run on request (iv:OnRequest). */
  readonly strategy: 'incremental' | 'recompute' | 'on request'
  readonly fallback?: string
  readonly figures: ViewFigures
  /** The current result: a SELECT's rows (in no particular order; see orderedRows), a CONSTRUCT's triples. */
  rows(): Map<string, Term>[]
  /** A SELECT's rows in their order: ORDER BY's (LIMIT and OFFSET applied), else by their values. */
  orderedRows(): Map<string, Term>[]
  quads(): Quad[]
  /** SELECT views with ORDER BY: each row's position (1-based), by its key (as rows() keys it). */
  index(row: Map<string, Term>): number | undefined
  /** Net change per tick; `replay` first delivers the current result as one change. */
  subscribe(fn: (d: ViewDelta) => void, opts?: { replay?: boolean }): () => void
  /**
   * Everything that changed after tick `tick`, consolidated ("since you opened this page"), from the
   * changes the view keeps (keepHistory, or its iv:deltaLog's retention); undefined when they no
   * longer reach back that far - read the whole result instead.
   */
  since(tick: number): ViewChange | undefined
  /** Keep the changes of at least the last `ticks` ticks that changed the view. */
  keepHistory(ticks: number): void
  /** The whole result as one change (a reader starting from nothing). */
  snapshot(): ViewChange
  footprint(): Record<string, number>
}

export interface ViewOptions {
  /** The graphs a view reads besides the default graph (the runtime's input graphs). */
  graphs: string[]
  functions?: Record<string, FnView>
  compiler?: ViewCompiler
  clock?: ViewClock
}

const warn = (msg: string) => console.warn(`[semblance] ${msg}`)

/** The predicates a view's query reads, and whether some pattern reads any predicate. */
function readPredicates(plan: ViewPlan): { iris: Set<string>; any: boolean } {
  const iris = new Set<string>()
  let any = false
  const add = (d: { iris: string[]; any: boolean } | undefined) => {
    if (!d) return void (any = true)
    any ||= d.any
    for (const i of d.iris) iris.add(i)
  }
  const visit = (part: Part) => {
    add(part.deps?.predicates())
    for (const x of part.derived ?? []) visit(x.part)
  }
  if (plan.kind === 'maintained') plan.parts.forEach(visit)
  else add(plan.deps?.predicates())
  return { iris, any }
}

/** The triple patterns a view's query reads (those its dependencies know). */
function readPatterns(plan: ViewPlan): Pat[] {
  const out: Pat[] = []
  const visit = (part: Part) => {
    out.push(...(part.deps?.patterns ?? []))
    for (const x of part.derived ?? []) visit(x.part)
  }
  if (plan.kind === 'maintained') plan.parts.forEach(visit)
  else out.push(...(plan.deps?.patterns ?? []))
  return out
}
const localName = (iri: string) => iri.replace(/^.*[#/]/, '')

/** A view's definition as read from the graph (a template of iv:targets is defined per instance). */
const NONE: Delta = { add: [], remove: [] }
/** iv:reads iv:Everything: what a rule's query reads - the input graphs, every view's output, what rules derive. */
const EVERYTHING = IV + 'Everything'
const SEM_BUILDING_BLOCK = NS.sem + 'BuildingBlock'

/** Which graphs beyond the input a view reads: the views graph (iv:reads a view), the derived graph (iv:reads a rendering). */
export interface Reads {
  readsViews?: boolean
  readsDerived?: boolean
}

interface Definition {
  iri: string
  /** The view node its triples are on (the template, for instances). */
  node: string
  /** For an instance of a template: the instance ($this). */
  focus?: string
  /**
   * A view a host effect defines (ViewRuntime.host): its query, not read from the graph; with
   * `attribute`, its partitions are by that variable and each output row is attributed to its value
   * (a rule maintained as a view: the focus).
   */
  hosted?: { query: string; form: 'select' | 'construct'; attribute?: string }
  /** For an instance of an iv:perQuery template: the node whose sem:select / sem:construct it runs. */
  query?: string
  /** The nodes that name its query (iv:perQuery): it is maintained while one of them is shown, and each says which view runs it (iv:run). */
  referrers?: string[]
  /** iv:strategy, when the instance's own (iv:followedBy) overrides the template's. */
  strategy?: string
  /** A referrer's binding (iv:bindsBy): $name is the value of `property` on `from`. */
  bind?: { name: string; from: string; property: string }
}

/** A template: its class (iv:targets), the property that names it (iv:perReferrer), or the queries it runs (iv:perQuery); `derived`: it reads what a rendering derives. */
interface Template {
  cls?: string
  referrer?: string
  perQuery?: PerQuery
  derived?: boolean
}

/** A parameter, resolved: what it reads, so a change to that re-resolves it. */
interface Param {
  name: string
  value?: Term
  /** Whether a changed triple can change the parameter's value. */
  reads: (q: Quad) => boolean
  /** The predicates such a triple has ('any': it cannot tell), so a tick asks only the views a change can retune. */
  predicates: string[] | 'any'
}

export class ViewRuntime {
  readonly graph: NamedNode
  readonly terms = new Terms()
  readonly totals: ViewTotals = { ticks: 0, rowsIn: 0, state: 0, ms: 0, partitions: 0, rebuilds: 0, steps: 0 }
  /** Every tick the runtime has run, numbered (delta logs name ticks by it). */
  tickNo = 0
  /** Compare every view with a from-scratch evaluation after every tick, and refuse fallbacks (tests). */
  strict = false
  clock: ViewClock
  /** Called when a window's next expiry is due: the runtime runs a tick with no input. */
  onTimer?: () => void
  /**
   * Whether a component is shown (the runtime asks its projections). A view with
   * iv:whileShown is maintained only while that component - or, for a class, one of its
   * instances - is shown; otherwise it is suspended, and rebuilt when it is shown again.
   */
  shown?: (component: string) => boolean
  /**
   * The graph a projection derives (its rules' output) that shows one of these components: a query run
   * on request (iv:OnRequest) reads it too, as a rule's own query would. Never stepped by a change, it
   * cannot feed back (views -> rules -> views).
   */
  derivedFor?: (components: string[]) => Term | undefined
  /**
   * The graph the rules derive (the first projection's) that a maintained view reads when it names a
   * rendering (iv:reads <rendering>): the runtime steps such views again after the projections, with
   * what they derived (Runtime: a round), until nothing more changes.
   */
  derivedGraph?: NamedNode
  /** Hear which views each tick stepped (a view that had something to do), e.g. a sheet's recalculation trace. */
  onStep(fn: (view: ViewHandle & { focus?: string }) => void): () => void {
    this.stepListeners.push(fn)
    return () => (this.stepListeners = this.stepListeners.filter((x) => x !== fn))
  }
  private stepListeners: ((view: ViewHandle & { focus?: string }) => void)[] = []
  /** A followed result set changed: its rows are written at the next refresh (flushPending), which this asks for. */
  onPending?: () => void
  /** Followed result sets (iv:ResultSet, maintained) whose rows wait for the next refresh, and the nodes naming them that were shown when they changed. */
  private pending = new Map<MaintainedView, Set<string>>()
  /** Times each view's step (the watchdog blames the slowest work of a turn). */
  watchdog?: { clock(): number; note(kind: 'view', iri: string, focus: string | undefined, count: number, ms: number): void }
  private views = new Map<string, MaintainedView>()
  /** The views by what they read: a tick visits the views its change reaches (reach.ts). */
  private readonly index = new ViewIndex()
  /** The least step position given out since the last sort (a view that reads no view goes first). */
  private firstPos = 0
  /** Views went first (place) or left since the last sort: `order` is rebuilt from their positions when read. */
  private orderStale = false
  private afterTicks: ((tick: number) => void)[] = []
  /** Views in the order they step: a view after the views it reads (iv:reads). */
  private order: MaintainedView[] = []
  /**
   * Templates: template IRI -> its class (iv:targets), or the property that names it (iv:perReferrer), or
   * names a query (iv:perQuery); `derived`: it reads what a rendering derives, where its referrers may be too.
   */
  private templates = new Map<string, Template>()
  /** Templates by their class (iv:targets), and the iv:perQuery ones: a changed triple finds its templates directly. */
  private templatesByClass = new Map<string, Set<string>>()
  private perQueryTemplates = new Set<string>()
  /** iv:perQuery instances: template -> instance IRI -> its definition's signature; and instance -> template. */
  private perQuery = new Map<string, Map<string, string>>()
  private instanceTemplate = new Map<string, string>()
  private refs = new Map<string, { q: Quad; n: number }>()
  private dataset: Set<string>
  readonly graphs: Term[]
  private started = false
  private prefer: 'sparql' | 'function' = 'sparql'
  private timer?: { at: number; cancel: () => void }
  private ctx: RuleContext
  private prefixText?: string
  /** View nodes with no implementation yet (their query is in a graph not loaded): defined once one arrives. */
  private undefinedViews = new Set<string>()

  /** The store's SPARQL prefixes (the framework's and those declared in the graph), cached until a declaration changes. */
  prefixes(): string {
    return (this.prefixText ??= prefixesFor(this.store))
  }

  constructor(
    readonly store: GraphStore,
    private readonly opts: ViewOptions,
  ) {
    const f = store.factory
    this.graph = f.namedNode(VIEW_GRAPH)
    this.graphs = [f.defaultGraph(), ...opts.graphs.map((g) => f.namedNode(g))]
    this.dataset = new Set(['', ...opts.graphs])
    this.clock = opts.clock ?? systemClock()
    this.ctx = createContext(store, [...this.graphs, this.graph] as never, '', [])
  }

  get isStarted(): boolean {
    return this.started
  }

  view(iri: string): ViewHandle | undefined {
    return this.views.get(iri)
  }

  all(): ViewHandle[] {
    return [...this.views.values()]
  }

  /** Every view's query text, as it runs (what reads a fragmented collection whole keeps it in memory, src/retention/fragments.ts). */
  queries(): { iri: string; query: string }[] {
    const out: { iri: string; query: string }[] = []
    for (const [iri, v] of this.views) if (v.text) out.push({ iri, query: v.text })
    return out
  }

  /** The instance of a template view (iv:targets) for one focus. */
  instanceOf(template: string, focus: string): string {
    return mint(focus, 'view-' + localName(template))
  }

  /** Compile every iv:View in the store and evaluate it; returns the change to the view graph (already applied). */
  start(prefer: 'sparql' | 'function' = 'sparql'): Delta {
    this.started = true
    this.prefer = prefer
    const out = new ZSet<Quad>()
    const f = this.store.factory
    // iv:perQuery templates first: a query that is a view of its own reads which nodes name it from them.
    const nodes = this.store.match(null, f.namedNode(RDF_TYPE), f.namedNode(IV + 'View')).flatMap((q) => (q.subject.termType === 'NamedNode' ? [q.subject.value] : []))
    const first = (iri: string) => (this.readPerQuery(iri) ? 0 : 1)
    nodes.sort((a, b) => first(a) - first(b))
    for (const node of nodes) for (const d of this.definitions(node)) this.define(d, out)
    for (const d of this.hosted.values()) this.define(d, out)
    this.sort()
    const now = this.clock.now()
    const applied: Delta = { add: [], remove: [] }
    const sinkNow = () => {
      const d = this.sink(out)
      merge(applied, d)
      out.clear()
    }
    sinkNow()
    for (const v of this.stepOrder()) {
      if (this.demanded(v)) out.plus(v.initial(now))
      else this.suspend(v)
      sinkNow()
    }
    this.check(now)
    this.reschedule()
    this.settled()
    return applied
  }

  /**
   * The views a view node defines: itself, or one per instance of the class (iv:targets), or one per
   * node that names it by the property (iv:perReferrer: `?node <property> <view>`).
   */
  private definitions(iri: string): Definition[] {
    const f = this.store.factory
    const perQuery = this.readPerQuery(iri)
    if (perQuery) return this.queryDefinitions(iri, perQuery)
    const cls = this.store.match(f.namedNode(iri), f.namedNode(IV + 'targets'), null)[0]?.object
    const referrer = this.store.match(f.namedNode(iri), f.namedNode(IV + 'perReferrer'), null)[0]?.object
    if (!cls && referrer?.termType !== 'NamedNode') {
      this.setTemplate(iri, undefined)
      // A query that is a view of its own (a followed one) still says which nodes it runs for (iv:run).
      const referrers = this.queryReferrers(iri)
      return [referrers.length ? { iri, node: iri, referrers } : { iri, node: iri }]
    }
    const derived = this.readsRendering(f.namedNode(iri))
    const was = this.templates.get(iri)
    this.setTemplate(iri, cls ? { cls: cls.value, derived } : { referrer: referrer!.value, derived })
    // A template that came later than the views (a graph loaded after start) with nothing to define
    // yet: what rules derive is read for it from now on, or it never hears of its referrers (#420).
    if (derived && (was?.derived !== derived || was.cls !== cls?.value || was.referrer !== referrer?.value)) this.derivedPreds = undefined
    const foci = cls
      ? this.store.match(null, f.namedNode(RDF_TYPE), cls as NamedNode).map((q) => q.subject)
      : this.store.match(null, referrer as NamedNode, f.namedNode(iri)).map((q) => q.subject)
    return [...new Set(foci.filter((t) => t.termType === 'NamedNode').map((t) => t.value))].map((focus) => ({ iri: this.instanceOf(iri, focus), node: iri, focus }))
  }

  /** Record (or, undefined, forget) a template, and file it by its class or as an iv:perQuery one. */
  private setTemplate(iri: string, t: Template | undefined) {
    const was = this.templates.get(iri)
    if (was?.cls) {
      const s = this.templatesByClass.get(was.cls)
      s?.delete(iri)
      if (s && !s.size) this.templatesByClass.delete(was.cls)
    }
    this.perQueryTemplates.delete(iri)
    if (!t) return void this.templates.delete(iri)
    this.templates.set(iri, t)
    if (t.cls) (this.templatesByClass.get(t.cls) ?? this.templatesByClass.set(t.cls, new Set()).get(t.cls)!).add(iri)
    if (t.perQuery) this.perQueryTemplates.add(iri)
  }

  /** Whether a node is an instance of a template (iv:targets its class, or names it by iv:perReferrer), as definitions() finds them. */
  private isInstance(tpl: string, focus: string): boolean {
    const t = this.templates.get(tpl)
    const f = this.store.factory
    if (t?.cls) return this.store.match(f.namedNode(focus), f.namedNode(RDF_TYPE), f.namedNode(t.cls)).length > 0
    if (t?.referrer) return this.store.match(f.namedNode(focus), f.namedNode(t.referrer), f.namedNode(tpl)).length > 0
    return false
  }

  /**
   * A template's instances (iv:perReferrer, iv:targets) each probe a change on their own, with $this a
   * constant; most of them find nothing. The template's query with $this the key routes a change once
   * to the foci it can reach (Dependencies.probe), and only their instances step: a change costs what
   * it reaches, not the number of instances. Null: the query cannot route (an instance then probes).
   */
  private routers = new Map<string, Dependencies | null>()
  /** This pass's routing per template: whether it routed the fixed part of the change, how much of the views' output, and the foci they reach. */
  private routed = new Map<string, { fixed: boolean; adds: number; removes: number; foci: Set<string> | 'all' }>()

  private router(v: MaintainedView): Dependencies | undefined {
    const tpl = v.def.node
    let r = this.routers.get(tpl)
    if (r === undefined) {
      r = null
      const node = this.store.factory.namedNode(tpl)
      const text = this.text(node, SEM.select) ?? this.text(node, SEM.construct)
      // A parameter (iv:parameter) is a constant in each instance but a free variable in the
      // template's text: routed through it, a change walks every triple its term takes part in
      // (`$collection $via ?m` from ?m reads all that points at ?m, the change log's statements
      // about it included, so a toggle would cost what its item's history holds, #670). Such a
      // template's instances probe on their own, their parameters put in.
      const parameters = v.params.map((p) => p.name).filter((n) => n !== 'this')
      try {
        const q = text && /[$?]this\b/.test(text) && !parameters.some((n) => new RegExp(`[$?]${n}\\b`).test(text)) ? parseQuery(text, prefixMap(this.prefixes())) : undefined
        const deps = q ? new Dependencies(this.store.factory, q.select.where, ['this']) : undefined
        if (deps && !deps.problem) r = deps
      } catch {
        r = null
      }
      this.routers.set(tpl, r)
    }
    return r ?? undefined
  }

  /**
   * Whether a change can reach this instance of a template (see routers); true when it cannot tell.
   * `fixed` is what the pass started with (the input, what rules derived, the runtime's writes:
   * routed once per template), `grown` the views' output so far (routed as it grows); a superset of
   * what the instance sees.
   */
  private reaches(v: MaintainedView, fixed: Delta[], grown: Delta, removed: readonly Quad[]): boolean {
    if (!v.def.focus || v.window || v.plan.kind !== 'maintained' || v.plan.parts.some((p) => p.derived?.length || p.window)) return true
    const deps = this.router(v)
    if (!deps) return true
    const hit = this.routeHit(v, deps, fixed, grown, removed)
    return hit.foci === 'all' || hit.foci.has(v.def.focus)
  }

  /** Route this pass's change for a template (of instance `v`) once, and what views wrote as it grows: the foci it reaches. */
  private routeHit(v: MaintainedView, deps: Dependencies, fixed: Delta[], grown: Delta, removed: readonly Quad[]): { fixed: boolean; adds: number; removes: number; foci: Set<string> | 'all' } {
    let hit = this.routed.get(v.def.node)
    if (!hit) this.routed.set(v.def.node, (hit = { fixed: false, adds: 0, removes: 0, foci: new Set() }))
    let lookup: Lookup | undefined
    const route = (q: Quad) => {
      if (hit!.foci === 'all') return
      for (const pat of deps.route(q)) {
        const keys = deps.probe(pat, q, (lookup ??= this.lookup(removed, v)))
        if (keys === 'global') return void (hit!.foci = 'all')
        for (const [k] of keys) {
          if (!k) return void (hit!.foci = 'all')
          hit!.foci.add(k.value)
        }
      }
    }
    if (!hit.fixed) {
      hit.fixed = true
      for (const d of fixed) for (const q of [...d.remove, ...d.add]) route(q)
    }
    for (; hit.removes < grown.remove.length; hit.removes++) route(grown.remove[hit.removes]!)
    for (; hit.adds < grown.add.length; hit.adds++) route(grown.add[hit.adds]!)
    return hit
  }

  /** Whether a view node reads what a rendering or a building block derives (iv:reads <rendering>, or iv:reads iv:Everything). */
  private readsRendering(node: NamedNode): boolean {
    const f = this.store.factory
    const slot = (o: NamedNode) => [SEM.Rendering, SEM_BUILDING_BLOCK].some((c) => this.store.match(o, f.namedNode(RDF_TYPE), f.namedNode(c)).length > 0)
    return this.store
      .match(node, f.namedNode(IV + 'reads'), null)
      .some((q) => q.object.termType === 'NamedNode' && (q.object.value === EVERYTHING || slot(q.object)))
  }

  /**
   * Whether a triple a rendering derived can reach a view: some view or template reads derived
   * triples (iv:reads <rendering>) by its predicate (the runtime keeps only these for a round).
   */
  readsDerived(q: Quad): boolean {
    const p = this.derivedPredicates()
    return !!p && (p.any || p.iris.has(q.predicate.value))
  }

  private derivedPreds?: { any: boolean; iris: Set<string> } | null
  private derivedPredicates(): { any: boolean; iris: Set<string> } | undefined {
    if (this.derivedPreds !== undefined) return this.derivedPreds ?? undefined
    const iris = new Set<string>()
    let any = false
    let some = false
    for (const v of this.views.values()) {
      if (!v.readsDerived) continue
      some = true
      const d = readPredicates(v.plan)
      any ||= d.any
      for (const i of d.iris) iris.add(i)
    }
    for (const t of this.templates.values()) {
      if (!t.derived) continue
      some = true
      if (t.referrer) iris.add(t.referrer)
      if (t.cls) iris.add(RDF_TYPE)
    }
    this.derivedPreds = some ? { any, iris } : null
    return this.derivedPreds ?? undefined
  }

  /** The runs on request that run again when a node changes (iv:refreshedBy): node -> their IRIs; undefined when none do. */
  private refreshNodes(): Map<string, string[]> | undefined {
    let out: Map<string, string[]> | undefined
    const f = this.store.factory
    for (const v of this.index.onRequest) {
      const by = this.templates.get(v.def.node)?.perQuery?.refreshedBy
      if (!by) continue
      for (const ref of v.def.referrers ?? []) {
        for (const q of this.store.match(f.namedNode(ref), f.namedNode(by), null)) {
          if (q.object.termType !== 'NamedNode') continue
          out ??= new Map()
          ;(out.get(q.object.value) ?? out.set(q.object.value, []).get(q.object.value)!).push(v.iri)
        }
      }
    }
    return out
  }

  /** A template's iv:perQuery declaration, if it has one. */
  private readPerQuery(iri: string): PerQuery | undefined {
    const f = this.store.factory
    const s = f.namedNode(iri)
    const property = this.one(s, IV + 'perQuery')
    if (property?.termType !== 'NamedNode') return undefined
    const cls = this.one(s, IV + 'referrerClass')
    // The class and its subclasses (instances are typed with the class they are).
    const classes = new Set<string>()
    if (cls?.termType === 'NamedNode') {
      const todo = [cls.value]
      while (todo.length) {
        const c = todo.pop()!
        if (classes.has(c)) continue
        classes.add(c)
        for (const q of this.store.match(null, f.namedNode(NS.rdfs + 'subClassOf'), f.namedNode(c))) if (q.subject.termType === 'NamedNode') todo.push(q.subject.value)
      }
    }
    const binds = this.one(s, IV + 'bindsBy')
    const bindProp = (p: string) => (binds ? this.one(binds, IV + p)?.value : undefined)
    const bind = binds ? { variable: bindProp('variableBy'), from: bindProp('fromBy'), property: bindProp('propertyBy') } : undefined
    return {
      property: property.value,
      listed: this.one(s, IV + 'listed')?.value === 'true',
      classes: classes.size ? classes : undefined,
      followedBy: this.one(s, IV + 'followedBy')?.value,
      refreshedBy: this.one(s, IV + 'refreshedBy')?.value,
      bind: bind?.variable && bind.from && bind.property ? (bind as PerQuery['bind']) : undefined,
    }
  }

  /**
   * The views of an iv:perQuery template: one per query node that a node (of iv:referrerClass) names by
   * the property, at the query's own IRI - unless the query is a view of its own - and one per referrer
   * that binds a variable (iv:bindsBy), at <referrer>/~run (<referrer>/~run-<n> for the nth query of
   * its list, iv:listed).
   */
  private queryDefinitions(tpl: string, pq: PerQuery): Definition[] {
    const f = this.store.factory
    const nn = (x: string) => f.namedNode(x)
    this.setTemplate(tpl, { perQuery: pq })
    const byIri = new Map<string, Definition>()
    for (const { subject, object, n } of this.namedQueries(pq)) {
      if (subject.termType !== 'NamedNode' || object.termType !== 'NamedNode') continue
      const ref = subject.value
      const query = object.value
      if (pq.classes && !this.store.match(subject, nn(RDF_TYPE), null).some((t) => pq.classes!.has(t.object.value))) continue
      if (!this.text(object, SEM.select) && !this.text(object, SEM.construct)) continue
      if (this.store.match(object, nn(RDF_TYPE), nn(IV + 'View')).length) continue
      const name = pq.bind ? this.one(subject, pq.bind.variable)?.value : undefined
      const from = name ? this.one(subject, pq.bind!.from) : undefined
      const property = name ? this.one(subject, pq.bind!.property) : undefined
      const bind = name && from?.termType === 'NamedNode' && property?.termType === 'NamedNode' ? { name, from: from.value, property: property.value } : undefined
      const iri = bind ? mint(ref, pq.listed ? `run-${n}` : 'run') : query
      const def = byIri.get(iri) ?? { iri, node: tpl, query, referrers: [], bind }
      if (!def.referrers!.includes(ref)) def.referrers!.push(ref)
      if (pq.followedBy && this.store.match(subject as NamedNode, nn(pq.followedBy), null).some((t) => t.object.value === 'true')) def.strategy = IV + 'Auto'
      byIri.set(iri, def)
    }
    const defs = [...byIri.values()]
    for (const d of defs) d.referrers!.sort()
    const sigs = new Map(defs.map((d) => [d.iri, JSON.stringify(d)]))
    for (const [iri, t] of this.instanceTemplate) if (t === tpl && !sigs.has(iri)) this.instanceTemplate.delete(iri)
    for (const iri of sigs.keys()) this.instanceTemplate.set(iri, tpl)
    this.perQuery.set(tpl, sigs)
    return defs
  }

  /**
   * The (node, query) pairs an iv:perQuery template's property says: its object, or each member of the
   * list it holds (iv:listed; n, from 1, is the member's place). A listed template remembers the list's
   * cells, so a change to one of them (rdf:first, rdf:rest) defines its views again.
   */
  private namedQueries(pq: PerQuery): { subject: Term; object: Term; n: number }[] {
    const f = this.store.factory
    const out: { subject: Term; object: Term; n: number }[] = []
    if (pq.listed) pq.cells = new Set()
    for (const q of this.store.match(null, f.namedNode(pq.property), null)) {
      if (!pq.listed) {
        out.push({ subject: q.subject, object: q.object, n: 1 })
        continue
      }
      const seen = new Set<string>()
      let cell: Term | undefined = q.object
      for (let n = 1; cell && cell.value !== RDF_NIL && !seen.has(termKey(cell)); n++) {
        seen.add(termKey(cell))
        pq.cells!.add(termKey(cell))
        const first = this.store.match(cell as NamedNode, f.namedNode(RDF_FIRST), null)[0]?.object
        if (first) out.push({ subject: q.subject, object: first, n })
        cell = this.store.match(cell as NamedNode, f.namedNode(RDF_REST), null)[0]?.object
      }
    }
    return out
  }

  /** The nodes that name a query by an iv:perQuery template's property (of its referrer class). */
  private queryReferrers(query: string): string[] {
    return this.allQueryReferrers().get(query) ?? []
  }

  /** Each query's nodes that name it (queryReferrers), sorted. */
  private allQueryReferrers(): Map<string, string[]> {
    const f = this.store.factory
    const out = new Map<string, Set<string>>()
    for (const t of this.templates.values()) {
      const pq = t.perQuery
      if (!pq) continue
      for (const q of this.namedQueries(pq)) {
        if (q.object.termType !== 'NamedNode' || q.subject.termType !== 'NamedNode') continue
        if (pq.classes && !this.store.match(q.subject as NamedNode, f.namedNode(RDF_TYPE), null).some((t) => pq.classes!.has(t.object.value))) continue
        if (pq.bind && this.one(q.subject, pq.bind.variable)) continue
        let names = out.get(q.object.value)
        if (!names) out.set(q.object.value, (names = new Set()))
        names.add(q.subject.value)
      }
    }
    return new Map([...out].map(([query, names]) => [query, [...names].sort()]))
  }

  /** Whether a changed triple can change which views an iv:perQuery template defines. */
  private perQueryReads(pq: PerQuery, q: Quad): boolean {
    const p = q.predicate.value
    if (pq.cells && (p === RDF_FIRST || p === RDF_REST)) return pq.cells.has(termKey(q.subject))
    if (p === pq.property || p === pq.followedBy || p === SEM.select || p === SEM.construct) return true
    if (pq.bind && (p === pq.bind.variable || p === pq.bind.from || p === pq.bind.property)) return true
    return p === RDF_TYPE && (q.object.value === IV + 'View' || !!pq.classes?.has(q.object.value))
  }

  /** One tick: the consolidated change of the input graphs. Returns the view graph's change (applied). */
  tick(delta: Delta): Delta {
    if (!this.started) return { add: [], remove: [] }
    this.tickNo++
    const t = performance.now()
    const now = this.clock.now()
    const inDataset = (q: Quad) => this.dataset.has(q.graph.value)
    const changes = { add: delta.add.filter(inDataset), remove: delta.remove.filter(inDataset) }
    // Beyond the input, only for the views that read them: what a rendering derived (the runtime's round
    // after the projections) and what the runtime wrote in the views graph (its figures, in idle time).
    const derivedGraph = this.derivedGraph
    const ofDerived = (q: Quad) => !!derivedGraph && q.graph.equals(derivedGraph)
    const derived = { add: delta.add.filter(ofDerived), remove: delta.remove.filter(ofDerived) }
    const ofViews = (q: Quad) => q.graph.equals(this.graph)
    const written = { add: delta.add.filter(ofViews), remove: delta.remove.filter(ofViews) }
    if ([...changes.add, ...changes.remove].some((q) => q.predicate.value === NS.sh + 'prefix' || q.predicate.value === NS.sh + 'namespace')) this.prefixText = undefined
    const out = new ZSet<Quad>()
    // A view's own triples (its query, its window, its parameters) changed: compile it again.
    const redefine = this.redefined
    this.redefined = new Set()
    const nodes = new Set<string>()
    const members = new Set<string>()
    // Instances of a template (iv:targets, iv:perReferrer) whose focus came or went: template -> foci.
    const foci = new Map<string, Set<string>>()
    const focusOf = (q: Quad, derivedOnly: boolean) => {
      if (q.subject.termType !== 'NamedNode') return
      const p = q.predicate.value
      const add = (tpl: string) => {
        if (derivedOnly && !this.templates.get(tpl)?.derived) return
        ;(foci.get(tpl) ?? foci.set(tpl, new Set()).get(tpl)!).add(q.subject.value)
      }
      if (p === RDF_TYPE) for (const tpl of this.templatesByClass.get(q.object.value) ?? []) add(tpl)
      if (q.object.termType === 'NamedNode' && this.templates.get(q.object.value)?.referrer === p) add(q.object.value)
    }
    const refreshed = this.refreshNodes()
    for (const q of [...changes.add, ...changes.remove]) {
      // A cell of a list of queries (iv:listed) may be a blank node.
      if (q.subject.termType !== 'NamedNode') {
        for (const tpl of this.perQueryTemplates) if (this.templates.get(tpl)!.perQuery!.cells && this.perQueryReads(this.templates.get(tpl)!.perQuery!, q)) members.add(tpl)
        continue
      }
      const s = q.subject.value
      // A node a run's referrer names to refresh it by (iv:refreshedBy) changed: it runs again.
      for (const iri of refreshed?.get(s) ?? []) redefine.add(iri)
      if (q.predicate.value === RDF_TYPE && q.object.value === IV + 'View') nodes.add(s)
      else if (this.views.has(s) || this.templates.has(s) || this.undefinedViews.has(s)) nodes.add(s)
      // An instance of a template's class, or a node naming it (iv:perReferrer), came or went.
      focusOf(q, false)
      // Its node, its window, or a query a template's instance runs (its text, or c:runCount) changed: it is defined again.
      for (const v of this.index.byNode.get(s) ?? []) redefine.add(v.iri)
      for (const tpl of this.perQueryTemplates) if (this.perQueryReads(this.templates.get(tpl)!.perQuery!, q)) members.add(tpl)
    }
    // A template that reads what a rendering derives: its referrers (or instances) may be derived too.
    for (const q of [...derived.add, ...derived.remove]) focusOf(q, true)
    // Only the instances that came or went are defined or dropped, one at a time; the others keep their state.
    const instanceDefs = new Map<string, Definition>()
    for (const [tpl, fs] of foci) {
      if (nodes.has(tpl)) continue
      for (const focus of fs) {
        const iri = this.instanceOf(tpl, focus)
        const is = this.isInstance(tpl, focus)
        if (is) instanceDefs.set(iri, { iri, node: tpl, focus })
        if (is !== this.views.has(iri)) redefine.add(iri)
      }
    }
    for (const tpl of members) {
      if (nodes.has(tpl)) continue
      const before = this.perQuery.get(tpl)
      if (before) {
        const after = new Map(this.definitions(tpl).map((d) => [d.iri, JSON.stringify(d)]))
        for (const [iri, sig] of after) if (before.get(iri) !== sig || !this.views.has(iri)) redefine.add(iri)
        for (const iri of before.keys()) if (!after.has(iri)) redefine.add(iri)
      }
    }
    for (const node of nodes) {
      for (const v of this.index.byDefNode.get(node) ?? []) redefine.add(v.iri)
      if (this.store.match(this.store.factory.namedNode(node), this.store.factory.namedNode(RDF_TYPE), this.store.factory.namedNode(IV + 'View')).length) for (const d of this.definitions(node)) redefine.add(d.iri)
    }
    // A query that is a view of its own says which nodes it runs for (iv:run): one that came later
    // than the view (a graph loaded later, in slices) is one more, whichever came first.
    if ([...members, ...nodes].some((tpl) => this.templates.get(tpl)?.perQuery)) {
      const referrers = this.allQueryReferrers()
      for (const v of this.views.values()) {
        if (v.def.node !== v.iri || v.def.query) continue
        if ((referrers.get(v.iri) ?? []).join() !== (v.def.referrers ?? []).join()) redefine.add(v.iri)
      }
    }
    // A parameter changed: retune in place (LIMIT / OFFSET), else compile again.
    const retuned = new Set<string>()
    const changed = [...changes.add, ...changes.remove]
    for (const v of this.index.retunable(new Set(changed.map((q) => q.predicate.value)))) {
      if (redefine.has(v.iri) || !v.params.length) continue
      if (!changed.some((q) => v.params.some((p) => p.reads(q)))) continue
      const params = this.resolve(v.def, v.paramNodes)
      if (params.every((p, i) => sameTerm(p.value, v.params[i]?.value))) continue
      // Run on request: a new value is a new run.
      if (v.onRequest) {
        redefine.add(v.iri)
        continue
      }
      const next = this.compileFor(v.def, params)
      if (next && v.retune(next, params, out, now, changes.remove)) {
        retuned.add(v.iri)
        // Its plan may read other predicates now.
        this.index.remove(v)
        this.file(v)
      } else redefine.add(v.iri)
    }
    const dropped = new Map<string, Definition>()
    for (const iri of redefine) {
      const old = this.views.get(iri)
      if (!old) continue
      dropped.set(iri, old.def)
      old.drop(out)
      this.index.remove(old)
      this.suspended.delete(old)
      this.views.delete(iri)
    }
    if (redefine.size) {
      const defs = new Map<string, Definition>()
      const viaNode = new Set<string>()
      for (const iri of redefine) {
        // An instance of a template whose node did not change: defined on its own, if its focus still is one.
        const d = instanceDefs.get(iri) ?? dropped.get(iri)
        const t = d?.focus && !d.query && !d.hosted && !nodes.has(d.node) ? this.templates.get(d.node) : undefined
        if (d && t && !t.perQuery) {
          if (instanceDefs.has(iri) || this.isInstance(d.node, d.focus!)) defs.set(iri, { iri, node: d.node, focus: d.focus })
          continue
        }
        const node = this.defNode(iri)
        if (node) viaNode.add(node)
      }
      for (const node of new Set([...nodes, ...viaNode])) {
        if (!this.store.match(this.store.factory.namedNode(node), this.store.factory.namedNode(RDF_TYPE), this.store.factory.namedNode(IV + 'View')).length) continue
        for (const d of this.definitions(node)) if (redefine.has(d.iri)) defs.set(d.iri, d)
      }
      for (const d of defs.values()) this.define(d, out)
      this.place([...defs.keys()].map((iri) => this.views.get(iri)).filter((v): v is MaintainedView => !!v), nodes)
    }
    let worked = false
    this.routed.clear()
    const viewDelta: Delta = { add: [], remove: [] }
    const applied: Delta = { add: [], remove: [] }
    // The views to step, in step order: those the change reaches, and those defined again.
    const queue = new StepQueue()
    let at = -Infinity
    const enqueue = (v: MaintainedView) => {
      if (v.pos > at) queue.push(v)
    }
    // A template whose instances a change reaches: its router says which (all, when it cannot tell).
    const reachedFoci = new Map<string, Set<string> | 'all'>()
    const fixedFor = (v: MaintainedView) => (v.readsDerived ? [changes, derived, written] : v.readsViews ? [changes, written] : [changes])
    const removedFor = (v: MaintainedView) => (v.readsViews || v.readsDerived ? [...changes.remove, ...(v.readsDerived ? derived.remove : []), ...written.remove, ...viewDelta.remove] : changes.remove)
    const touch = (tpl: string) => {
      const inst = this.index.instances.get(tpl)
      const sample = inst?.values().next().value
      if (!sample) return
      let seen = reachedFoci.get(tpl)
      if (seen === 'all') return
      const deps = this.router(sample)
      const hit = deps ? this.routeHit(sample, deps, fixedFor(sample), sample.readsViews || sample.readsDerived ? viewDelta : NONE, removedFor(sample)) : undefined
      if (!hit || hit.foci === 'all') {
        reachedFoci.set(tpl, 'all')
        for (const v of inst!.values()) enqueue(v)
        return
      }
      if (!seen) reachedFoci.set(tpl, (seen = new Set()))
      for (const focus of hit.foci) {
        if (seen.has(focus)) continue
        seen.add(focus)
        const v = inst!.get(focus)
        if (v) enqueue(v)
      }
    }
    // What a part of the tick's change reaches: `sees` says which views see that part.
    const readers = new Set<string>()
    const reach = (quads: Quad[], sees: (v: MaintainedView) => boolean, readersOnly = false) => {
      if (!quads.length) return
      this.index.reached(
        new Set(quads.map((q) => q.predicate.value)),
        (v) => sees(v) && enqueue(v),
        (tpl) => {
          const sample = this.index.instances.get(tpl)?.values().next().value
          if (!sample || !sees(sample)) return
          if (sample.readsViews || sample.readsDerived) readers.add(tpl)
          touch(tpl)
        },
        readersOnly,
      )
    }
    const readsViews = (v: MaintainedView) => v.readsViews || v.readsDerived
    let grownAdds = 0
    let grownRemoves = 0
    const flush = () => {
      if (out.size) {
        const d = this.sink(out)
        out.clear()
        merge(applied, d)
        merge(viewDelta, d)
      }
      // What the views wrote reaches the views that read them.
      if (grownAdds === viewDelta.add.length && grownRemoves === viewDelta.remove.length) return
      const fresh = [...viewDelta.remove.slice(grownRemoves), ...viewDelta.add.slice(grownAdds)]
      grownAdds = viewDelta.add.length
      grownRemoves = viewDelta.remove.length
      reach(fresh, readsViews, true)
      for (const tpl of readers) touch(tpl)
    }
    for (const v of this.index.always) enqueue(v)
    for (const iri of redefine) {
      const v = this.views.get(iri)
      if (v) enqueue(v)
    }
    reach([...changes.add, ...changes.remove], () => true)
    reach([...derived.add, ...derived.remove], (v) => v.readsDerived, true)
    reach([...written.add, ...written.remove], readsViews, true)
    flush()
    let withViews: { at: string; delta: Delta } | undefined
    for (let v = queue.pop(); v; v = queue.pop()) {
      at = v.pos
      if (this.views.get(v.iri) !== v || v.suspended) continue
      this.totals.steps++
      if ((v.whileShown || v.def.query) && !this.demanded(v)) {
        this.suspend(v)
        continue
      }
      if (redefine.has(v.iri) && !retuned.has(v.iri)) {
        out.plus(v.initial(now))
        for (const l of this.stepListeners) l(v)
        flush()
        continue
      }
      // A view that reads other views' output sees what they wrote this tick, and the figures the runtime
      // wrote about them (not about itself: its own figures change because it stepped); a view that reads
      // what a rendering derives sees that. One change for all such views of a kind until another view
      // writes (probes then share its removed triples' index), unless the write has figures of its own.
      let own = changes
      if (v.readsViews || v.readsDerived) {
        const mark = (v.readsDerived ? 'd' : 'v') + (viewDelta.add.length + viewDelta.remove.length)
        const mine = (q: Quad) => q.subject.value === v!.iri
        const build = (skip?: (q: Quad) => boolean): Delta => {
          const d: Delta = { add: [...changes.add], remove: [...changes.remove] }
          if (v!.readsDerived) merge(d, derived)
          merge(d, skip ? { add: written.add.filter((q) => !skip(q)), remove: written.remove.filter((q) => !skip(q)) } : written)
          merge(d, viewDelta)
          return d
        }
        if (written.add.some(mine) || written.remove.some(mine)) own = build(mine)
        else {
          if (withViews?.at !== mark) withViews = { at: mark, delta: build() }
          own = withViews.delta
        }
      }
      if (!this.reaches(v, fixedFor(v), v.readsViews || v.readsDerived ? viewDelta : NONE, own.remove)) continue
      const w = this.watchdog
      const t0 = w ? w.clock() : 0
      const d = v.step(own, now)
      if (w) w.note('view', v.iri, undefined, d?.size ?? 0, w.clock() - t0)
      if (d) {
        out.plus(d)
        worked = true
        for (const l of this.stepListeners) l(v)
      }
      flush()
    }
    if (worked || redefine.size) {
      this.totals.ticks++
      this.totals.ms += performance.now() - t
    }
    this.check(now)
    this.reschedule()
    this.settled()
    return applied
  }

  private defNode(iri: string): string | undefined {
    const tpl = this.instanceTemplate.get(iri)
    if (tpl) return tpl
    if (this.store.match(this.store.factory.namedNode(iri), this.store.factory.namedNode(RDF_TYPE), this.store.factory.namedNode(IV + 'View')).length) return iri
    for (const tpl of this.templates.keys()) if (iri.endsWith('/~view-' + localName(tpl))) return tpl
    return undefined
  }

  /**
   * A followed result set changed (a person reads it): its rows are written once at the next refresh,
   * for every change since, as a rule that follows a query re-runs once a frame (sem:NextFrame).
   */
  markPending(v: MaintainedView) {
    if (this.pending.has(v)) return
    this.pending.set(v, new Set((v.def.referrers ?? []).filter((c) => this.shown?.(c) ?? true)))
    this.onPending?.()
  }

  /** Forget what a view had waiting (it was dropped, or wrote its rows). */
  unpend(v: MaintainedView) {
    this.pending.delete(v)
  }

  /** Write the rows of the followed result sets that changed since the last refresh; returns the view graph's change (applied). */
  flushPending(): Delta {
    const out = new ZSet<Quad>()
    for (const v of this.pending.keys()) if (this.views.get(v.iri) === v) v.writeResultSet(out)
    this.pending.clear()
    return out.size ? this.sink(out) : { add: [], remove: [] }
  }

  /** Whether the last resume() stopped at its deadline with views still to rebuild. */
  resumeLeft = false

  /**
   * Rebuild suspended views whose component is shown again; returns the view graph's change
   * (applied). Given a deadline (performance.now(); idle time preparing hidden content), it
   * rebuilds one view at least and stops at the deadline (resumeLeft): a later call goes on.
   */
  resume(until = Infinity): Delta {
    const out = new ZSet<Quad>()
    const now = this.clock.now()
    const applied: Delta = { add: [], remove: [] }
    let rebuilt = false
    this.resumeLeft = false
    // The suspended views alone, in step order.
    for (const v of [...this.suspended].sort((a, b) => a.pos - b.pos)) {
      if (this.views.get(v.iri) !== v || !v.suspended) {
        this.suspended.delete(v)
        continue
      }
      if (!this.demanded(v)) continue
      if (rebuilt && performance.now() >= until) {
        this.resumeLeft = true
        break
      }
      rebuilt = true
      v.suspended = false
      this.suspended.delete(v)
      out.plus(v.rebuild(now))
      const d = this.sink(out)
      out.clear()
      merge(applied, d)
    }
    // A result set that changed while a node naming it was hidden: that node shown now, it is written now.
    for (const [v, wasShown] of [...this.pending]) {
      if (!v.def.referrers?.some((c) => !wasShown.has(c) && (this.shown?.(c) ?? true))) continue
      this.pending.delete(v)
      if (this.views.get(v.iri) !== v) continue
      v.writeResultSet(out)
      const d = this.sink(out)
      out.clear()
      merge(applied, d)
    }
    if (!applied.add.length && !applied.remove.length) return applied
    // What the rules have just derived reaches a view over it in its round (Runtime.rounds), which checks it.
    this.check(now, (v) => !v.readsDerived)
    this.reschedule()
    this.settled()
    return applied
  }

  /**
   * The graphs that arrive after start have arrived (Runtime.reread). A view maintained incrementally
   * has followed them, but a run on request is stepped by no change, and a window was compiled from
   * what was known of its stream and has passed over what came out of order: those are defined again,
   * in the next tick.
   */
  reread(): void {
    for (const v of this.views.values()) if (v.onRequest || v.window) this.redefined.add(v.iri)
  }

  /** The views the next tick defines again. */
  private redefined = new Set<string>()

  /** Views suspended while what they are shown for is hidden (resume rebuilds them). */
  private suspended = new Set<MaintainedView>()

  private suspend(v: MaintainedView) {
    v.suspended = true
    this.suspended.add(v)
  }

  private demanded(v: MaintainedView): boolean {
    // An instance of an iv:perQuery template runs while a node naming its query is shown.
    if (v.def.query && v.def.referrers && this.shown) return v.def.referrers.some((c) => this.shown!(c))
    if (!v.whileShown || !this.shown) return true
    const instances = this.instancesOf(v.whileShown)
    return (instances.length ? instances.map((q) => q.subject.value) : [v.whileShown]).some((c) => this.shown!(c))
  }

  /** The nodes of a class, its subclasses' included. */
  private instancesOf(cls: string): Quad[] {
    const f = this.store.factory
    const seen = new Set([cls])
    const out: Quad[] = []
    for (const c of seen) {
      for (const q of this.store.match(null, f.namedNode(RDF_TYPE), f.namedNode(c))) out.push(q)
      for (const q of this.store.match(null, f.namedNode(RDFS_SUBCLASS), f.namedNode(c))) if (q.subject.termType === 'NamedNode') seen.add(q.subject.value)
    }
    return out
  }

  private hosted = new Map<string, Definition>()

  /**
   * A view a host effect defines rather than the graph (a persistence policy's CONSTRUCT): maintained
   * like any other, ephemeral (its output goes to subscribers and since(), never to the views graph),
   * a fallback to recompute expected. Defined now if the runtime has started, else when it starts.
   */
  host(iri: string, query: string, form: 'select' | 'construct' = 'construct'): ViewHandle | undefined {
    const def: Definition = { iri, node: iri, hosted: { query, form } }
    this.hosted.set(iri, def)
    if (!this.started) return undefined
    const out = new ZSet<Quad>()
    this.views.get(iri)?.drop(out)
    this.define(def, out)
    this.sort()
    const v = this.views.get(iri)
    if (v) out.plus(v.initial(this.clock.now()))
    this.sink(out)
    return v
  }

  /**
   * A rule maintained as a view (iv:strategy iv:Incremental on a rule): its CONSTRUCT, with ?this
   * (the focus) as the partition key, hosted; each output row belongs to its ?this. The engine reads a
   * focus's output from it and hears which foci changed. Undefined: the runtime has not started, or
   * the query cannot be maintained (the rule is evaluated as usual).
   */
  hostRule(iri: string, query: string): RuleView | undefined {
    const def: Definition = { iri, node: iri, hosted: { query, form: 'construct', attribute: 'this' } }
    if (!this.started || !this.store.sparql) return undefined
    const plan = this.compileFor(def, [])
    if (!plan || plan.kind !== 'maintained') return undefined
    this.hosted.set(iri, def)
    const out = new ZSet<Quad>()
    this.views.get(iri)?.drop(out)
    this.define(def, out)
    this.sort()
    const v = this.views.get(iri)!
    out.plus(v.initial(this.clock.now()))
    this.sink(out)
    return {
      view: v,
      quads: (focus) => v.quadsFor(focus),
      onChange: (fn) => v.onFoci(fn),
      dispose: () => this.unhost(iri),
    }
  }

  /** Stop maintaining a hosted view. */
  unhost(iri: string): void {
    this.hosted.delete(iri)
    const v = this.views.get(iri)
    if (!v) return
    const out = new ZSet<Quad>()
    v.drop(out)
    this.index.remove(v)
    this.suspended.delete(v)
    this.views.delete(iri)
    this.sort()
    this.sink(out)
  }

  /** Called after every tick (and start, and a resume) once every view has settled: replication pumps here. */
  afterTick(fn: (tick: number) => void): () => void {
    this.afterTicks.push(fn)
    return () => (this.afterTicks = this.afterTicks.filter((x) => x !== fn))
  }

  private settled() {
    for (const fn of this.afterTicks) fn(this.tickNo)
  }

  /** Stop: no window expiry fires any more (the store is being let go). */
  dispose(): void {
    this.timer?.cancel()
    this.timer = undefined
    this.onTimer = undefined
  }

  /** What every view holds (soak tests). */
  footprint(): Record<string, number> {
    const out: Record<string, number> = { views: this.views.size, refs: this.refs.size, terms: this.terms.size }
    for (const v of this.views.values()) for (const [k, n] of Object.entries(v.footprint())) out[k] = (out[k] ?? 0) + n
    return out
  }

  /**
   * The figures of views marked iv:measured, as triples on each view (idle time: the
   * runtime writes them, and views that read the views graph step with them - never with their
   * own, so this cannot feed back).
   * A from-scratch evaluation is timed at most every `sampleMs` for comparison.
   */
  figures(sampleMs = 1000): Delta {
    const f = this.store.factory
    const nn = (p: string) => f.namedNode(p)
    const now = this.clock.now()
    const add: Quad[] = []
    const remove: Quad[] = []
    const set = (s: NamedNode, p: string, o: Term) => {
      const old = this.store.match(s, nn(p), null, this.graph)
      if (old.length === 1 && old[0]!.object.equals(o)) return
      for (const q of old) remove.push(q)
      add.push(f.quad(s, nn(p), o, this.graph))
    }
    const int = (n: number) => f.literal(String(Math.round(n)), nn(NS.xsd + 'integer'))
    const dec = (n: number) => f.literal(n.toFixed(3), nn(NS.xsd + 'decimal'))
    for (const v of this.views.values()) {
      const s = nn(v.iri)
      // Suspended, it holds no rows to count: its figures wait until it is shown.
      if (v.suspended || this.store.match(nn(v.def.node), nn(IV + 'measured'), null).every((q) => q.object.value !== 'true')) continue
      set(s, IV + 'stateRows', int(v.stateRows()))
      set(s, IV + 'ticks', int(v.figures.ticks))
      set(s, IV + 'lastRows', int(v.figures.lastRows))
      set(s, IV + 'lastMs', dec(v.figures.lastMs))
      set(s, IV + 'meanMs', dec(v.figures.ticks ? v.figures.ms / v.figures.ticks : 0))
      if (v.lateMembers() !== undefined) set(s, IV + 'lateMembers', int(v.lateMembers()!))
      if (this.store.sparql && (v.sampledAt === undefined || now - v.sampledAt >= sampleMs)) {
        v.sampledAt = now
        const t = performance.now()
        const n = v.fromScratch(now).length
        set(s, IV + 'scratchMs', dec(performance.now() - t))
        set(s, IV + 'scratchRows', int(n))
        set(s, IV + 'inputRows', int(v.inputRows()))
        // The maintained result against that run: the check a page can show (✓ / ✕).
        set(s, IV + 'resultRows', int(v.plan.form === 'select' ? v.rows().length : v.quads().length))
        set(s, IV + 'matches', f.literal(String(v.compare(now) === undefined), nn(NS.xsd + 'boolean')))
        set(s, IV + 'checkedTick', int(this.tickNo))
      }
    }
    return { add, remove }
  }

  /** The view node's annotations, as the input says them (not what the runtime wrote about it in the views graph). */
  private one(node: Term, p: string): Term | undefined {
    return this.store.match(node as NamedNode, this.store.factory.namedNode(p), null).find((q) => !q.graph.equals(this.graph))?.object
  }

  /** Parameters (iv:parameter) of a view, resolved for its focus. */
  private resolve(def: Definition, nodes: Term[]): Param[] {
    const f = this.store.factory
    const bound: Param[] = []
    if (def.bind) {
      const { name, from, property } = def.bind
      bound.push({ name, value: this.store.match(f.namedNode(from), f.namedNode(property), null)[0]?.object, reads: (q) => q.subject.value === from && q.predicate.value === property, predicates: [property] })
    }
    return [...bound, ...nodes.map((n) => {
      const name = this.one(n, IV + 'variable')?.value ?? ''
      const select = this.one(n, IV + 'select')?.value
      const property = this.one(n, IV + 'property')
      const from = this.one(n, IV + 'from') ?? (def.focus ? f.namedNode(def.focus) : undefined)
      const fallback = this.one(n, IV + 'default')
      let value: Term | undefined
      let reads: Param['reads'] = () => false
      let predicates: Param['predicates'] = []
      if (select) {
        const text = def.focus ? select.replaceAll('$this', `<${def.focus}>`) : select
        // What it reads: the triple patterns of its query (anything, when they cannot be read).
        try {
          const deps = new Dependencies(f, parseQuery(text, prefixMap(this.prefixes())).select.where, [])
          reads = deps.problem ? () => true : (q) => deps.route(q).length > 0
          const read = deps.predicates()
          predicates = deps.problem || read.any ? 'any' : read.iris
        } catch {
          reads = () => true
          predicates = 'any'
        }
        const row = this.store.sparql ? this.store.select(this.prefixes() + '\n' + text, this.datasetFor({ readsViews: true }) as never)[0] : undefined
        value = row?.get('value') ?? (row ? [...row.values()][0] : undefined)
      } else if (property && from) {
        reads = (q) => q.subject.equals(from) && q.predicate.equals(property)
        predicates = [property.value]
        value = this.store.match(from as NamedNode, property as NamedNode, null)[0]?.object
      }
      return { name, value: value ?? fallback, reads, predicates }
    })]
  }

  /** A query's text (sem:select or sem:construct), unless blank: a blank one is no query. */
  private text(node: Term, p: string): string | undefined {
    const t = this.one(node, p)?.value
    return t && /[^ \t\r\n]/.test(t) ? t : undefined
  }

  /** A view's query text, with $this and its parameters put in; `missing` names a parameter with no value. */
  private queryText(def: Definition, params: Param[]): { form: 'select' | 'construct'; query: string; missing?: string } {
    const s = this.store.factory.namedNode(def.query ?? def.node)
    const select = def.hosted ? (def.hosted.form === 'select' ? def.hosted.query : undefined) : this.text(s, SEM.select)
    const construct = def.hosted ? (def.hosted.form === 'construct' ? def.hosted.query : undefined) : this.text(s, SEM.construct)
    const form = construct ? 'construct' : 'select'
    let query = construct ?? select ?? ''
    if (def.focus) query = query.replaceAll('$this', `<${def.focus}>`)
    for (const p of [...params].sort((a, b) => b.name.length - a.name.length)) {
      if (!p.value) return { form, query, missing: p.name }
      query = query.replaceAll('$' + p.name, p.value.termType === 'Literal' && /integer$/.test(p.value.datatype.value) ? p.value.value : sparqlTerm(p.value))
    }
    return { form, query }
  }

  private compileFor(def: Definition, params: Param[]): ViewPlan | undefined {
    // A store without SPARQL runs no SPARQL plan, not even a recompute.
    if (!this.store.sparql) return undefined
    const f = this.store.factory
    const s = f.namedNode(def.node)
    const { form, query, missing } = this.queryText(def, params)
    const construct = form === 'construct'
    if (missing !== undefined) return { kind: 'recompute', form, query, reason: `the parameter $${missing} has no value (and no iv:default)` }
    const window = this.readWindow(def)
    const partitionBy = this.one(s, IV + 'partitionBy')?.value
    const reads: Reads = { readsViews: this.store.match(s, f.namedNode(IV + 'reads'), null).length > 0, readsDerived: this.readsRendering(s) }
    const source: ViewSource = {
      iri: def.iri,
      form: construct ? 'construct' : 'select',
      query,
      prefixes: this.prefixes(),
      over: this.one(s, IV + 'over')?.value,
      reads: reads.readsViews || reads.readsDerived,
      partitionBy: def.hosted?.attribute ? [def.hosted.attribute] : partitionBy ? partitionBy.split(/[\s,]+/).map((v) => v.replace(/^[?$]/, '')).filter(Boolean) : undefined,
      window,
      graphs: this.datasetFor(reads).filter((g) => g.termType === 'NamedNode').map((g) => g.value),
    }
    if (!source.query) return undefined
    return (this.opts.compiler ?? compiler).compile(source, this.runner(reads))
  }

  /**
   * A view's iv:window as declared: iv:SlidingWindow (iv:range), iv:TumblingWindow (iv:size,
   * iv:keep, iv:bucketVariable), iv:CountWindow (ldes:amount), each with iv:timeBy and iv:clock
   * (iv:WallClock, or iv:EventTime with iv:lateness). A window that says too little is ignored, with a warning.
   */
  private readWindow(def: Definition): WindowSource | undefined {
    const f = this.store.factory
    const node = this.one(f.namedNode(def.node), IV + 'window')
    if (!node) return undefined
    const types = new Set(this.store.match(node as NamedNode, f.namedNode(RDF_TYPE), null).map((q) => q.object.value))
    const duration = (p: string) => {
      const v = this.one(node, p)?.value
      return v ? parseDuration(v) : undefined
    }
    const timeBy = this.one(node, IV + 'timeBy')?.value
    const eventTime = this.one(node, IV + 'clock')?.value === IV + 'EventTime'
    const clock = { timeBy, eventTime: eventTime || undefined, latenessMs: eventTime ? (duration(IV + 'lateness') ?? 0) : undefined }
    if (types.has(IV + 'CountWindow')) {
      const amount = Number(this.one(node, NS.ldes + 'amount')?.value)
      if (Number.isInteger(amount) && amount >= 0) return { kind: 'count', amount, timeBy }
      warn(`<${def.iri}>: an iv:CountWindow needs an ldes:amount`)
      return undefined
    }
    if (types.has(IV + 'TumblingWindow')) {
      const sizeMs = duration(IV + 'size')
      const keep = Number(this.one(node, IV + 'keep')?.value ?? 1)
      if (sizeMs && Number.isInteger(keep) && keep > 0) return { kind: 'tumbling', sizeMs, keep, bucketVar: this.one(node, IV + 'bucketVariable')?.value.replace(/^[?$]/, ''), ...clock }
      warn(`<${def.iri}>: an iv:TumblingWindow needs an iv:size duration (and a positive iv:keep)`)
      return undefined
    }
    const rangeMs = duration(IV + 'range')
    if (rangeMs !== undefined) return { kind: 'sliding', rangeMs, ...clock }
    warn(`<${def.iri}>: iv:window needs an iv:range duration`)
    return undefined
  }

  private define(def: Definition, out: ZSet<Quad>) {
    const f = this.store.factory
    const s = f.namedNode(def.node)
    const fn = this.one(s, SEM.function)?.value
    // A hosted view is expected to fall back now and then (its query is someone else's): iv:Auto.
    const strategy = def.hosted ? IV + 'Auto' : (def.strategy ?? this.one(s, IV + 'strategy')?.value)
    const windowNode = this.one(s, IV + 'window')
    const paramNodes = this.store.match(s, f.namedNode(IV + 'parameter'), null).map((q) => q.object)
    const params = this.resolve(def, paramNodes)
    const fnView = fn ? this.opts.functions?.[fn] : undefined
    if (fn && !fnView) throw new Error(`No view function registered for "${fn}" (<${def.iri}>)`)
    const hasQuery = !!def.hosted || !!(this.text(f.namedNode(def.query ?? def.node), SEM.construct) ?? this.text(f.namedNode(def.query ?? def.node), SEM.select))
    // Run on request (iv:OnRequest): no circuit, a run when defined, when its query or a parameter
    // changes and when shown again; never for a change to the data.
    const onRequest = strategy === IV + 'OnRequest'
    if (onRequest && !this.store.sparql) return
    const text = onRequest ? this.queryText(def, params) : undefined
    const sparqlPlan = text ? ({ kind: 'recompute', form: text.form, query: text.query, reason: 'run on request' } satisfies ViewPlan) : this.compileFor(def, params)
    const useFn = fnView && (!this.store.sparql || this.prefer === 'function' || !hasQuery)
    let plan: ViewPlan
    if (useFn) plan = this.fnPlan(fnView!, def, sparqlPlan)
    else if (sparqlPlan) plan = sparqlPlan
    else {
      // Not defined yet (a graph loaded later states its query): defined when it does (tick).
      this.undefinedViews.add(def.node)
      if (fn || hasQuery) warn(`<${def.iri}> has no implementation this store can run; skipped`)
      return
    }
    this.undefinedViews.delete(def.node)
    if (plan.kind === 'recompute' && !onRequest) {
      const note = `<${def.iri}> is recomputed from scratch: ${plan.reason}`
      // iv:Auto says a fallback is expected (a query typed into the workbench): no error, no warning; strict still compares it.
      if (strategy === IV + 'Incremental' || (this.strict && strategy !== IV + 'Auto')) throw new Error(note)
      if (strategy !== IV + 'Auto') warn(note)
    }
    const view = new MaintainedView(this, def, plan, windowNode?.termType === 'NamedNode' ? windowNode.value : undefined)
    view.params = params
    view.paramNodes = paramNodes
    view.onRequest = onRequest
    // Run on request, asked for its plan (iv:explain): the plan it would be maintained by, compiled
    // only - nothing is evaluated (the compiler's evaluators run only in a circuit, which it has none of).
    if (onRequest && plan.kind === 'recompute' && this.explains(def)) view.explained = this.compileFor(def, params)
    const written = text ?? this.queryText(def, params)
    view.text = written.query
    // A run with a parameter that has no value would read every triple ($name a variable): none.
    view.missing = written.missing
    view.whileShown = this.one(s, IV + 'whileShown')?.value ?? def.focus
    view.deltaLog = this.one(s, IV + 'deltaLog')?.value
    if (view.deltaLog) view.keepHistory(this.retained(view.deltaLog) ?? 12)
    // iv:ResultSet: a SELECT's rows in the views graph, a CONSTRUCT's triples nowhere (a query typed into the workbench).
    const materialize = this.one(s, IV + 'materialize')?.value
    view.materialize = materialize === IV + 'Graph'
    if (materialize === IV + 'ResultSet') view.resultSet = new ResultSetWriter()
    view.eachTick = this.one(s, IV + 'writeEach')?.value === IV + 'Tick'
    view.ephemeral = !!def.hosted || materialize === IV + 'Ephemeral' || (materialize === IV + 'ResultSet' && plan.form === 'construct')
    view.reads = this.store.match(s, f.namedNode(IV + 'reads'), null).map((q) => q.object.value)
    view.readsViews = view.reads.length > 0
    view.readsDerived = this.readsRendering(s)
    const old = this.views.get(def.iri)
    if (old) this.index.remove(old), this.suspended.delete(old)
    this.views.set(def.iri, view)
    this.file(view)
    out.plus(view.planQuads())
  }

  /** Whether a view run on request writes the plan it would be maintained by (iv:explain true on its query or its node). */
  private explains(def: Definition): boolean {
    const f = this.store.factory
    return [def.query, def.node].some((n) => !!n && this.one(f.namedNode(n), IV + 'explain')?.value === 'true')
  }

  /** Step order: views that read other views (iv:reads) after them. */
  private sort() {
    this.derivedPreds = undefined
    this.routers.clear()
    const done = new Set<MaintainedView>()
    const order: MaintainedView[] = []
    const visit = (v: MaintainedView, depth: number) => {
      if (done.has(v) || depth > 32) return
      done.add(v)
      for (const r of v.reads) for (const w of this.views.values()) if (w !== v && (w.iri === r || w.def.node === r)) visit(w, depth + 1)
      // iv:reads iv:Everything: after every view that does not read everything too.
      if (v.reads.includes(EVERYTHING)) for (const w of this.views.values()) if (w !== v && !w.reads.includes(EVERYTHING)) visit(w, depth + 1)
      order.push(v)
    }
    for (const v of this.views.values()) visit(v, 0)
    this.order = order
    order.forEach((v, i) => (v.pos = i))
    this.firstPos = 0
    this.orderStale = false
    this.unread()
  }

  /** The views in step order. */
  private stepOrder(): MaintainedView[] {
    if (this.orderStale) {
      this.order = [...this.views.values()].sort((a, b) => a.pos - b.pos)
      this.orderStale = false
    }
    return this.order
  }

  /**
   * Put views defined again in the step order. Instances of a template that had instances before,
   * reading no view, go first (nothing they read steps before them): one at a time, without
   * ordering every view again. Anything else sorts.
   */
  private place(defined: MaintainedView[], nodes: Set<string>) {
    const added = new Map<string, number>()
    for (const v of defined) added.set(v.def.node, (added.get(v.def.node) ?? 0) + 1)
    const first = (v: MaintainedView) =>
      !!v.def.focus &&
      (this.index.byDefNode.get(v.def.node)?.size ?? 0) > added.get(v.def.node)! &&
      !v.reads.some((r) => r === EVERYTHING || this.views.has(r) || this.index.byDefNode.has(r))
    if (nodes.size || !defined.every(first)) return this.sort()
    for (const v of defined) v.pos = --this.firstPos
    this.orderStale = true
  }

  /** File a view in the index by what it reads. */
  private file(v: MaintainedView) {
    const plan = v.plan
    const read = readPredicates(plan)
    const routable = !!v.def.focus && !v.window && !v.onRequest && !v.def.query && !v.def.hosted && plan.kind === 'maintained' && !plan.parts.some((p) => p.derived?.length || p.window)
    const timed = plan.kind === 'maintained' && plan.parts.some((p) => !!p.window)
    this.index.add(v, read.any ? 'any' : [...read.iris], routable, timed)
  }

  /** Pairs already warned about (unread). */
  private readonly warnedUnread = new Set<string>()

  /**
   * A view that reads what another view writes (a pattern of its query that a triple of the other's
   * template fits, on a named subject or object), but does not say iv:reads, reads the input graphs
   * alone: it never sees that output, and has no rows, silently. Say so, once per pair.
   */
  private unread() {
    const written: { view: string; s?: string; p: string; o?: string }[] = []
    const named = (n: Node) => (n.k === 'iri' ? n.v : undefined)
    for (const w of this.views.values()) {
      if (w.ephemeral || w.plan.kind !== 'maintained' || w.plan.form !== 'construct') continue
      for (const t of w.plan.template ?? []) if ('iri' in t.p) written.push({ view: w.def.node, s: named(t.s), p: t.p.iri, o: named(t.o) })
    }
    if (!written.length) return
    const term = (x: Pos) => ('t' in x && x.t.termType === 'NamedNode' ? x.t.value : undefined)
    for (const v of this.views.values()) {
      if (v.readsViews || v.readsDerived) continue
      for (const pat of readPatterns(v.plan)) {
        const p = 'path' in pat.p ? undefined : term(pat.p)
        const s = term(pat.s)
        const o = term(pat.o)
        if (!p || (!s && !o)) continue
        for (const w of written) {
          // The same predicate, and a named subject or object both name (any other position may fit).
          if (w.p !== p || w.view === v.def.node || !((s && s === w.s && (!o || !w.o || o === w.o)) || (o && o === w.o && (!s || !w.s || s === w.s)))) continue
          const key = `${v.def.node} ${w.view}`
          if (this.warnedUnread.has(key)) continue
          this.warnedUnread.add(key)
          warn(`<${v.def.node}> reads <${p}>, which the view <${w.view}> writes: it sees that only with iv:reads <${w.view}>`)
        }
      }
    }
  }

  /** A function view's plan: the function's evaluators, the SPARQL view's oracle if it has one. */
  private fnPlan(fn: FnView, def: Definition, sparql: ViewPlan | undefined): MaintainedPlan {
    const f = this.store.factory
    const declared = this.readWindow(def)
    const timeBy = declared ? (declared.timeBy ?? (fn.stream ? this.runner().timestampPath(fn.stream) : undefined)) : undefined
    const keys = fn.streamVar ? [fn.streamVar, fn.memberVar] : [fn.memberVar]
    const slots = [...keys, ...fn.groupBy.filter((g) => !keys.includes(g)), ...fn.aggregates.map((a) => a.slot).filter((s) => s !== '*' && !keys.includes(s) && !fn.groupBy.includes(s))]
    const part: Part = {
      keys,
      slots: [...new Set(slots)],
      stream: { stream: fn.stream, streamVar: fn.streamVar, memberVar: fn.memberVar },
      window: declared && timeBy && fn.stream ? { ...declared, stream: fn.stream, timeBy } : undefined,
      local: (batch) => {
        const out = new Map<string, Map<string, Term>[]>()
        const members = batch ? batch.map((k) => ({ stream: (fn.streamVar ? k[0] : f.namedNode(fn.stream!)) as NamedNode, member: k[k.length - 1] as NamedNode })) : this.members(fn.stream)
        for (const { stream, member } of members) {
          const rows = fn.local(this.ctx, stream, member)
          for (const r of rows) {
            r.set(fn.memberVar, member)
            if (fn.streamVar) r.set(fn.streamVar, stream)
          }
          if (rows.length) out.set(keyString(fn.streamVar ? [stream, member] : [member]), rows)
        }
        return out
      },
      op: { k: 'group', groupBy: fn.groupBy, aggregates: fn.aggregates },
      vars: [...fn.groupBy, ...fn.aggregates.map((a) => a.as)],
      algebra: { local: `function ${fn.local.name || 'local'}`, op: `Group((${fn.groupBy.map((v) => '?' + v).join(' ')}), ${fn.aggregates.map((a) => `${a.fn} AS ?${a.as}`).join(', ')})` },
    }
    return {
      kind: 'maintained',
      form: this.one(f.namedNode(def.node), SEM.construct) ? 'construct' : 'select',
      parts: [part],
      vars: part.vars,
      output: fn.output ? (row) => fn.output!(this.ctx, row).map((q) => f.quad(q.subject, q.predicate, q.object, this.graph)) : undefined,
      reference: sparql?.kind === 'maintained' ? sparql.reference : sparql?.kind === 'recompute' ? () => sparql.query : undefined,
      algebra: { output: fn.output ? 'function' : undefined },
      signature: 'function',
    }
  }

  /**
   * The graphs a view reads: the input graphs; the views graph for views that read other views; and
   * the derived graph (derivedGraph) for views that read what a rendering derives.
   */
  datasetFor(reads: Reads = {}): Term[] {
    const graphs = reads.readsViews || reads.readsDerived ? [...this.graphs, this.graph] : this.graphs
    return reads.readsDerived && this.derivedGraph ? [...graphs, this.derivedGraph] : graphs
  }

  runner(reads: Reads = {}, extra: Term[] = []) {
    const prefixes = this.prefixes()
    const f = this.store.factory
    // Read when it runs: the derived graph becomes known once the first projection exists (after views start).
    const fixed = reads.readsDerived ? undefined : [...this.datasetFor(reads), ...extra]
    const graphs = () => fixed ?? [...this.datasetFor(reads), ...extra]
    return {
      factory: f,
      select: (q: string) => this.store.select(prefixes + '\n' + q, graphs() as never),
      construct: (q: string) => this.store.construct(prefixes + '\n' + q, graphs() as never).map((x) => f.quad(x.subject, x.predicate, x.object, this.graph)),
      timestampPath: (stream: string) => this.store.match(f.namedNode(stream), f.namedNode(NS.ldes + 'timestampPath'), null)[0]?.object.value,
    }
  }

  /**
   * Triple lookups over a view's graphs with this tick's removed triples put back: the old and
   * the new state together, for dependency probes.
   */
  private removedIndex = new WeakMap<readonly Quad[], Map<string, Quad[]>>()

  lookup(removed: readonly Quad[], reads: Reads): Lookup {
    let removedBy = this.removedIndex.get(removed)
    if (!removedBy && removed.length) this.removedIndex.set(removed, (removedBy = indexRemoved(removed)))
    return probeLookup({ store: this.store, graphs: this.datasetFor(reads), removed, removedBy, graphMode: 'named' })
  }

  /** A stream's retention (tree:view/ldes:retentionPolicy/ldes:amount), if it has one. */
  retained(stream: string): number | undefined {
    const f = this.store.factory
    const one = (s: Term, p: string) => this.store.match(s as NamedNode, f.namedNode(p), null)[0]?.object
    const view = one(f.namedNode(stream), NS.tree + 'view')
    const policy = view && one(view, NS.ldes + 'retentionPolicy')
    const amount = policy && one(policy, NS.ldes + 'amount')
    return amount ? Number(amount.value) : undefined
  }

  /** Members of a stream (or of every stream) now, in the views' dataset. */
  members(stream: string | undefined, member?: string): { stream: NamedNode; member: NamedNode }[] {
    const f = this.store.factory
    const out: { stream: NamedNode; member: NamedNode }[] = []
    const seen = new Set<string>()
    for (const g of this.graphs) {
      for (const q of this.store.match(stream ? f.namedNode(stream) : null, f.namedNode(TREE_MEMBER), member ? f.namedNode(member) : null, g as never)) {
        if (q.object.termType !== 'NamedNode' || q.subject.termType !== 'NamedNode') continue
        const k = q.subject.value + ' ' + q.object.value
        if (!seen.has(k)) seen.add(k), out.push({ stream: q.subject, member: q.object })
      }
    }
    return out
  }

  timestamp(member: NamedNode, timeBy: string): number | undefined {
    for (const g of this.graphs) {
      const t = this.store.match(member, this.store.factory.namedNode(timeBy), null, g as never)[0]?.object
      if (!t) continue
      const n = Number(t.value)
      return Number.isNaN(n) ? Date.parse(t.value) : n
    }
    return undefined
  }

  /** Apply a change of view output (weights) to the store through reference counts. */
  private sink(out: ZSet<Quad>): Delta {
    const add: Quad[] = []
    const remove: Quad[] = []
    const f = this.store.factory
    for (const [k, q0, w] of out.entries()) {
      const q = q0.graph.equals(this.graph) ? q0 : f.quad(q0.subject, q0.predicate, q0.object, this.graph)
      const ref = this.refs.get(k)
      const n = (ref?.n ?? 0) + w
      if (n < 0) throw new Error(`view output went negative for ${k}`)
      if (!ref && n > 0) {
        this.refs.set(k, { q, n })
        if (!this.store.has(q)) this.store.add(q), add.push(q)
      } else if (ref && n === 0) {
        this.refs.delete(k)
        if (this.store.has(ref.q)) this.store.delete(ref.q), remove.push(ref.q)
      } else if (ref) ref.n = n
    }
    let state = 0
    for (const v of this.views.values()) state += v.stateRows()
    this.totals.state = state
    return { add, remove }
  }

  /** Strict mode: every view equals its from-scratch evaluation. */
  private check(now: number, due: (v: MaintainedView) => boolean = () => true) {
    if (!this.strict || !this.store.sparql) return
    for (const v of this.views.values()) {
      if (v.suspended || v.onRequest || !due(v)) continue
      const problem = v.compare(now)
      if (problem) throw new Error(`View <${v.iri}> differs from a from-scratch evaluation: ${problem}`)
    }
  }

  private reschedule() {
    let next: number | undefined
    for (const v of this.index.timed) {
      const at = v.nextExpiry()
      if (at !== undefined && (next === undefined || at < next)) next = at
    }
    if (next === this.timer?.at) return
    this.timer?.cancel()
    this.timer = undefined
    if (next === undefined) return
    const at = next
    this.timer = {
      at,
      cancel: this.clock.schedule(at, () => {
        if (this.timer?.at === at) this.timer = undefined
        this.onTimer?.()
      }),
    }
  }

  /** The view runtime's context (function views read through it). */
  get context(): RuleContext {
    return this.ctx
  }
}

/** An iv:perQuery template: the property that names a query, the referrers' classes, and what they may say. */
interface PerQuery {
  property: string
  /** iv:listed: the property holds a list of queries. */
  listed?: boolean
  /** The cells of those lists, as last read (termKey). */
  cells?: Set<string>
  classes?: Set<string>
  followedBy?: string
  /** iv:refreshedBy: a run on request runs again when a triple about the node a referrer names by it changes. */
  refreshedBy?: string
  bind?: { variable: string; from: string; property: string }
}

const sameTerm = (a: Term | undefined, b: Term | undefined) => (!a && !b) || (!!a && !!b && a.equals(b))

/** A partition's cached contribution: its rows (as interned ids), and whether they count (inside the window). */
interface PartitionState {
  key: Term[]
  rows: number[][]
  inWindow: boolean
}

type Row = Map<string, Term>

/** Append a change to another; a change can hold more quads than a call can take arguments. */
function merge(into: Delta, d: Delta) {
  for (const q of d.add) into.add.push(q)
  for (const q of d.remove) into.remove.push(q)
}

const rowKey = (ids: readonly number[]) => ids.join(',')

/** What happened in a tick, for the delta log. */
interface Happened {
  appended: number
  retired: number
  changed: number
  expired: number
  groups: { key: string; before?: Term; after?: Term }[]
  rowsIn: number
  rowsOut: number
}

/** One part's state: its partitions, and what its operator holds. */
class PartState {
  partitions = new Map<string, PartitionState>()
  part: Part
  /** Stream parts without exact dependencies: member IRI -> its partition keys (for the member closure). */
  byMember = new Map<string, Set<string>>()
  partitionRows = 0
  groups = new Map<string, Group>()
  /** GROUP BY: each group's emitted row. */
  emitted = new Map<string, Row>()
  /** Bag / DISTINCT: output rows with their weight. */
  counts = new Map<string, { row: Row; ids: number[]; n: number }>()
  /** The window (window.ts): which of the stream's members count now. */
  win?: WindowState
  post: PostCache
  slotIndex: Map<string, number>
  /** The derived subqueries' own states (Part.derived), stepped before this part. */
  inner: PartState[]

  constructor(
    part: Part,
    readonly view: MaintainedView,
  ) {
    this.part = part
    this.slotIndex = new Map(part.slots.map((s, i) => [s, i]))
    this.post = new PostCache(view, part.post)
    this.inner = (part.derived ?? []).map((d) => new PartState(d.part, view))
    if (part.window) this.win = new WindowState(part.window, view.rt.store, () => view.rt.datasetFor(view))
  }

  /** The derived subqueries' current rows (what the body's evaluation inlines). */
  private derivedRows(): Map<string, Term>[][] | undefined {
    if (!this.inner.length) return undefined
    return this.inner.map((ps) => [...ps.current().entries()].flatMap(([, r, w]) => Array.from({ length: w }, () => r)))
  }

  /**
   * Step the derived subqueries with this tick's change; the partitions their changed rows reach
   * (merged into `into`), or 'all'.
   */
  stepDerived(changes: Delta, now: number, happened: Happened, into: Map<string, (Term | undefined)[]>): 'all' | undefined {
    let all = false
    this.inner.forEach((ps, i) => {
      const touched = changes.add.length || changes.remove.length ? ps.touched(changes) : new Map<string, (Term | undefined)[]>()
      // A derived part's own derived parts step inside its update.
      const nested = ps.inner.length ? ps.stepDerived(changes, now, happened, touched === 'all' ? new Map() : touched) : undefined
      if (touched !== 'all' && nested !== 'all' && !touched.size) return
      const d = ps.update(touched === 'all' || nested === 'all' ? undefined : touched, now, happened)
      if (all || !d.size) return
      const lookup = this.rt.lookup(changes.remove, this.view)
      for (const [, row] of d.entries()) {
        const keys = this.part.deps!.probeDerived(i, row, lookup)
        if (keys === 'global') return void (all = true)
        for (const k of keys) into.set(keyString(k), k)
      }
    })
    return all ? 'all' : undefined
  }

  get rt() {
    return this.view.rt
  }

  /**
   * The same part with other constants (a parameter changed; the structure is the same): the
   * partitions that may differ - those the changed patterns match, before and after - or 'all'
   * when the change is elsewhere in the body (a FILTER). Derived parts are evaluated anew here.
   */
  retarget(next: Part, now: number, happened: Happened, removed: readonly Quad[]): Map<string, (Term | undefined)[]> | 'all' {
    const old = this.part
    this.part = next
    if (old.scan) return old.algebra.local === next.algebra.local ? new Map() : 'all'
    let all = false
    this.inner.forEach((ps, i) => {
      if (ps.retarget(next.derived![i]!.part, now, happened, removed) === 'all' || ps.part.algebra.local !== old.derived![i]!.part.algebra.local) {
        ps.update(undefined, now, happened)
        all = true
      }
    })
    if (all) return 'all'
    const touched = new Map<string, (Term | undefined)[]>()
    // An expression over the rows changed (a parameter in an aggregate's argument): every partition.
    if (old.head !== next.head) return 'all'
    if (old.algebra.local === next.algebra.local) return touched
    if (!old.deps || !next.deps || old.patternless !== next.patternless || old.deps.patterns.length !== next.deps.patterns.length) return 'all'
    const lookup = this.rt.lookup(removed, this.view)
    const constant = (x: import('./deps.ts').Pos | { path: unknown }) => ('t' in x ? x.t : null)
    for (let j = 0; j < old.deps.patterns.length; j++) {
      const a = old.deps.patterns[j]!
      const b = next.deps.patterns[j]!
      if (JSON.stringify([a.s, a.p, a.o]) === JSON.stringify([b.s, b.p, b.o])) continue
      for (const [deps, pat] of [[old.deps, a], [next.deps, b]] as const) {
        if ('path' in pat.p) return 'all'
        for (const q of lookup(constant(pat.s), constant(pat.p), constant(pat.o))) {
          const keys = deps.probe(pat, q, lookup)
          if (keys === 'global') return 'all'
          for (const k of keys) touched.set(keyString(k), k)
        }
      }
    }
    return touched
  }

  /** Every partition anew (start, rebuild). */
  all(now: number, happened: Happened): ZSet<Row> {
    this.win?.load()
    for (const ps of this.inner) ps.all(now, happened)
    return this.update(undefined, now, happened)
  }

  /**
   * The partitions this tick's change touches (by key string; a key with undefined parts is a
   * slice: every partition that agrees with the rest); 'all' when it reaches every one.
   */
  touched(changes: Delta): Map<string, (Term | undefined)[]> | 'all' {
    const p = this.part
    const touched = new Map<string, (Term | undefined)[]>()
    if (p.deps) {
      let lookup: Lookup | undefined
      const candidates = new Map<string, (Term | undefined)[]>()
      for (const q of [...changes.remove, ...changes.add]) {
        for (const pat of p.deps.route(q)) {
          const keys = p.deps.probe(pat, q, (lookup ??= this.rt.lookup(changes.remove, this.view)))
          if (keys === 'global') return 'all'
          for (const k of keys) candidates.set(keyString(k), k)
        }
      }
      // A key that had no rows must now match the patterns over the key alone to have any.
      const anchors = p.deps.anchors()
      const unknown: [string, Term[]][] = []
      for (const [k, key] of candidates) {
        if (this.partitions.has(k) || key.some((t) => !t) || !anchors.length) touched.set(k, key)
        else unknown.push([k, key as Term[]])
      }
      for (const [k, key] of this.anchoredAll(anchors, unknown)) touched.set(k, key)
      return touched
    }
    // A stream part written as functions: membership, a triple of the member or of a node minted under
    // it, or one that names the member (the log says it was undone: beh:undone).
    const s = p.stream!
    for (const q of [...changes.remove, ...changes.add]) {
      if (q.predicate.value === TREE_MEMBER && q.object.termType === 'NamedNode' && (!s.stream || q.subject.value === s.stream)) {
        const key = s.streamVar ? [q.subject, q.object] : [q.object]
        touched.set(keyString(key), key)
        continue
      }
      if (q.object.termType === 'NamedNode') for (const k of this.byMember.get(q.object.value) ?? []) touched.set(k, this.partitions.get(k)!.key)
      if (q.subject.termType !== 'NamedNode') continue
      for (let x = q.subject.value; ; ) {
        for (const k of this.byMember.get(x) ?? []) touched.set(k, this.partitions.get(k)!.key)
        const o = owningFocus(x)
        if (o === x) break
        x = o
      }
    }
    return touched
  }

  /** A pattern over the key alone, as the store is asked it in graph g. */
  private anchorPattern(a: import('./deps.ts').Pat, key: Term[], g: Term): MatchPattern {
    const keys = this.part.keys
    const val = (pos: { v: string } | { t: Term }) => ('t' in pos ? pos.t : key[keys.indexOf(pos.v)]) ?? null
    return [val(a.s), val(a.p as { v: string } | { t: Term }), val(a.o), g]
  }

  private anchored(a: import('./deps.ts').Pat, key: Term[]): boolean {
    for (const g of this.rt.datasetFor(this.view)) if (this.rt.store.match(...(this.anchorPattern(a, key, g) as [never, never, never, never])).length) return true
    return false
  }

  /**
   * The keys that match every anchor in some graph of the dataset: asked together in one
   * crossing where the store can (store.matchBatch, #248), else key by key.
   */
  private anchoredAll(anchors: readonly import('./deps.ts').Pat[], keys: readonly [string, Term[]][]): [string, Term[]][] {
    const store = this.rt.store
    const graphs = this.rt.datasetFor(this.view)
    if (!store.matchBatch || keys.length * anchors.length * graphs.length < 2) return keys.filter(([, key]) => anchors.every((a) => this.anchored(a, key)))
    const patterns: MatchPattern[] = []
    for (const [, key] of keys) for (const a of anchors) for (const g of graphs) patterns.push(this.anchorPattern(a, key, g))
    const found = store.matchBatch(patterns)
    let i = 0
    const out: [string, Term[]][] = []
    for (const entry of keys) {
      let all = true
      for (let j = 0; j < anchors.length; j++) {
        let some = false
        for (let n = 0; n < graphs.length; n++, i++) if (found[i]!.length) some = true
        all &&= some
      }
      if (all) out.push(entry)
    }
    return out
  }

  /** Partitions by one part of their key: position -> term key -> partition keys (keys of more than one variable). */
  private byPosition: Map<string, Set<string>>[] = []

  private index(key: string, terms: Term[], w: 1 | -1) {
    if (terms.length < 2) return
    terms.forEach((t, i) => {
      const m = (this.byPosition[i] ??= new Map())
      const k = termKey(t)
      let set = m.get(k)
      if (w > 0) {
        if (!set) m.set(k, (set = new Set()))
        set.add(key)
      } else if (set) {
        set.delete(key)
        if (!set.size) m.delete(k)
      }
    })
  }

  /** The cached partitions a slice (a key with undefined parts) covers. */
  private slice(key: (Term | undefined)[]): string[] {
    const at = key.findIndex((t) => !!t)
    if (at < 0) return [...this.partitions.keys()]
    const candidates = this.byPosition[at]?.get(termKey(key[at]!)) ?? new Set<string>()
    return [...candidates].filter((k) => {
      const terms = this.partitions.get(k)!.key
      return key.every((t, i) => !t || t.equals(terms[i]!))
    })
  }

  /** Evaluate partitions (all, or those keyed, or slices of them) and push their change through the operator. */
  update(keys: Map<string, (Term | undefined)[]> | undefined, now: number, happened: Happened): ZSet<Row> {
    if (this.part.scan) return this.rescan(happened)
    const p = this.part
    const terms = this.rt.terms
    const f = this.rt.store.factory
    const out = new ZSet<Row>()
    const dirty = new Set<string>()
    const enter = (st: PartitionState, w: 1 | -1) => {
      for (const r of st.rows) this.enter(r, w, dirty, out)
      happened.rowsIn += st.rows.length
    }
    const release = (st: PartitionState) => {
      for (const r of st.rows) for (const id of r) terms.release(id)
    }
    let evaluated: Map<string, Row[]>
    let visit: Set<string>
    const derived = this.derivedRows()
    // A key VALUES cannot hold (a blank node): every partition, once.
    if (keys && [...keys.values()].some((k) => k.some((t) => t?.termType === 'BlankNode'))) keys = undefined
    if (keys === undefined) {
      evaluated = p.local(undefined, derived)
      visit = new Set([...this.partitions.keys(), ...evaluated.keys()])
    } else {
      let batch = [...keys.values()]
      // Function parts: only current members are evaluated (a retired member has no rows).
      if (!p.deps && p.stream) batch = batch.filter((k) => this.rt.members(p.stream!.streamVar ? k[0]!.value : p.stream!.stream, k[k.length - 1]!.value).length)
      evaluated = batch.length ? p.local(batch, derived) : new Map()
      visit = new Set()
      for (const [k, key] of keys) {
        if (key.every((t) => !!t)) visit.add(k)
        else for (const c of this.slice(key)) visit.add(c)
      }
      for (const k of evaluated.keys()) visit.add(k)
    }
    this.view.rt.totals.partitions += keys === undefined ? evaluated.size : visit.size
    this.view.figures.partitions += keys === undefined ? evaluated.size : visit.size
    // The window moves first: which members count now, and which changed side.
    const win = this.win
    const flips = win ? win.reconcile(now) : undefined
    const memberOf = (key: Term[]) => key[key.length - 1]!.value
    for (const key of visit) {
      const old = this.partitions.get(key)
      const found = evaluated.get(key)
      let next: PartitionState | undefined
      if (found?.length) {
        const keyTerms = old?.key ?? p.keys.map((k) => found[0]!.get(k)!)
        const member = win ? memberOf(keyTerms) : undefined
        // A tumbling window's bucket is a column the window binds, not the body.
        const bucket = win && p.window!.bucketVar ? win.bucket(member!) : undefined
        if (bucket) for (const row of found) row.set(p.window!.bucketVar!, bucket)
        const ids = found.map((row) => p.slots.map((s) => terms.id(row.get(s))))
        next = { key: keyTerms, rows: ids, inWindow: !win || win.isIn(member!) }
        if (old && old.inWindow === next.inWindow && sameRows(old.rows, ids)) continue
        for (const r of ids) for (const id of r) terms.retain(id)
      }
      if (!old && !next) continue
      happened[old && next ? 'changed' : next ? 'appended' : 'retired']++
      if (old?.inWindow) enter(old, -1)
      if (old) release(old), (this.partitionRows -= old.rows.length)
      if (next) {
        if (!old && (!p.deps || win)) {
          const m = next.key[next.key.length - 1]!.value
          let ks = this.byMember.get(m)
          if (!ks) this.byMember.set(m, (ks = new Set()))
          ks.add(key)
        }
        this.partitionRows += next.rows.length
        if (!old) this.index(key, next.key, 1)
        this.partitions.set(key, next)
        if (next.inWindow) enter(next, 1)
      } else if (old) {
        this.partitions.delete(key)
        this.index(key, old.key, -1)
        if (!p.deps || win) {
          const m = old.key[old.key.length - 1]!.value
          const ks = this.byMember.get(m)
          ks?.delete(key)
          if (!ks?.size) this.byMember.delete(m)
        }
      }
    }
    // Members that changed side without their partition changing: in, or out (aged out, pushed out by newer ones).
    if (flips)
      for (const m of flips)
        for (const key of this.byMember.get(m) ?? []) {
          if (visit.has(key)) continue
          const st = this.partitions.get(key)!
          const inside = win!.isIn(m)
          if (st.inWindow === inside) continue
          enter(st, inside ? 1 : -1)
          st.inWindow = inside
          happened[inside ? 'appended' : 'expired']++
        }
    terms.sweep()
    if (p.op.k === 'group') this.groupOutput(dirty, out, happened, f)
    return this.post.map(out)
  }

  private rescannedAt = -1

  /** A triple's row of a scan (Part.scan): its terms by the part's variables, interned. */
  private scanRow(q: Quad): number[] {
    const { s, p } = this.part.scan!
    return this.part.vars.map((v) => this.rt.terms.id('v' in s && s.v === v ? q.subject : 'v' in p && p.v === v ? q.predicate : q.object))
  }

  /** A scan's step: each triple that came or went counts for its row, which is in while some triple gives it. */
  scanned(changes: Delta, happened: Happened): ZSet<Row> {
    const out = new ZSet<Row>()
    // Read from the store this tick (a parameter moved the pattern): these triples are counted already.
    if (this.rescannedAt === this.rt.tickNo) return out
    const dirty = new Set<string>()
    for (const [qs, w] of [[changes.remove, -1], [changes.add, 1]] as const) {
      for (const q of qs) {
        if (!this.part.deps!.route(q).length) continue
        this.enter(this.scanRow(q), w, dirty, out)
        happened.rowsIn++
      }
    }
    this.rt.terms.sweep()
    return out
  }

  /** A scan read from the store (start, rebuild, a parameter changed its pattern): its counts anew, and the rows that differ. */
  private rescan(happened: Happened): ZSet<Row> {
    const { s, p, o } = this.part.scan!
    const constant = (x: Pos) => ('t' in x ? x.t : null)
    const counted = new Map<string, { ids: number[]; n: number }>()
    for (const g of this.rt.datasetFor(this.view)) {
      for (const q of this.rt.store.match(constant(s) as never, constant(p) as never, constant(o) as never, g as never)) {
        const ids = this.scanRow(q)
        const k = rowKey(ids)
        const c = counted.get(k)
        if (c) c.n++
        else counted.set(k, { ids, n: 1 })
      }
    }
    const out = new ZSet<Row>()
    const dirty = new Set<string>()
    for (const [k, c] of this.counts) {
      if (counted.has(k)) continue
      c.n = 1
      this.enter(c.ids, -1, dirty, out)
    }
    for (const [k, { ids, n }] of counted) {
      if (!this.counts.has(k)) this.enter(ids, 1, dirty, out)
      this.counts.get(k)!.n = n
    }
    happened.rowsIn += counted.size
    this.rescannedAt = this.rt.tickNo
    this.rt.terms.sweep()
    return out
  }

  /** A partition row enters (w = 1) or leaves (-1) the operator. */
  private enter(r: number[], w: 1 | -1, dirty: Set<string>, out: ZSet<Row>) {
    const p = this.part
    const terms = this.rt.terms
    const op = p.op
    if (op.k === 'group') {
      const gIds = op.groupBy.map((v) => r[this.slotIndex.get(v)!]!)
      const gk = rowKey(gIds)
      let g = this.groups.get(gk)
      if (!g) {
        gIds.forEach((id) => terms.retain(id))
        this.groups.set(gk, (g = newGroup(terms, gIds, op.aggregates)))
      }
      g.rows += w
      op.aggregates.forEach((a, i) => accumulate(terms, a, g!.accs[i]!, a.slot === '*' ? 0 : r[this.slotIndex.get(a.slot)!]!, w))
      dirty.add(gk)
      return
    }
    // Bag and DISTINCT: the row projected on the part's variables.
    const ids = p.vars.map((v) => r[this.slotIndex.get(v)!]!)
    const k = rowKey(ids)
    let c = this.counts.get(k)
    if (!c) {
      const row: Row = new Map()
      p.vars.forEach((v, i) => {
        const t = terms.term(ids[i]!)
        if (t) row.set(v, t)
      })
      ids.forEach((id) => terms.retain(id))
      this.counts.set(k, (c = { row, ids, n: 0 }))
    }
    const before = c.n
    c.n += w
    if (op.k === 'bag') out.add(mapKey(c.row), c.row, w)
    else if (before === 0 && c.n > 0) out.add(mapKey(c.row), c.row, 1)
    else if (before > 0 && c.n === 0) out.add(mapKey(c.row), c.row, -1)
    if (c.n === 0) {
      c.ids.forEach((id) => terms.release(id))
      this.counts.delete(k)
    }
  }

  /** The groups that changed: their old rows out, their new rows in. */
  private groupOutput(dirty: Set<string>, out: ZSet<Row>, happened: Happened, f: import('../store/types.ts').Factory) {
    const op = this.part.op as Extract<Part['op'], { k: 'group' }>
    const terms = this.rt.terms
    // Every query with aggregates and no GROUP BY has its one group, even empty (COUNT 0).
    if (!op.groupBy.length && !this.groups.has('')) {
      this.groups.set('', newGroup(this.rt.terms, [], op.aggregates))
      dirty.add('')
    }
    for (const gk of dirty) {
      const g = this.groups.get(gk)!
      const before = this.emitted.get(gk)
      let row: Row | undefined
      if (g.rows > 0 || !op.groupBy.length) {
        row = new Map()
        op.groupBy.forEach((v, i) => {
          const t = terms.term(g.ids[i]!)
          if (t) row!.set(v, t)
        })
        op.aggregates.forEach((a, i) => {
          const t = result(f, terms, a, g.accs[i]!)
          if (t) row!.set(a.as, t)
        })
      } else {
        g.ids.forEach((id) => terms.release(id))
        this.groups.delete(gk)
      }
      const rk = row ? mapKey(row) : undefined
      if ((before && rk === mapKey(before)) || (!before && !row)) continue
      const first = op.aggregates.find((a) => !a.as.startsWith('__'))?.as ?? op.aggregates[0]?.as
      happened.groups.push({ key: groupLabel(op.groupBy.map((v) => (row ?? before!).get(v))) || first || '', before: first ? before?.get(first) : undefined, after: first ? row?.get(first) : undefined })
      if (before) out.add(mapKey(before), before, -1), this.emitted.delete(gk)
      if (row) out.add(rk!, row, 1), this.emitted.set(gk, row)
    }
  }

  /** The part's current output (its integral). */
  current(): ZSet<Row> {
    const z = new ZSet<Row>()
    if (this.part.op.k === 'group') for (const r of this.emitted.values()) z.add(mapKey(r), r, 1)
    else for (const c of this.counts.values()) z.add(mapKey(c.row), c.row, this.part.op.k === 'bag' ? c.n : 1)
    return this.post.current(z)
  }

  reset() {
    for (const ps of this.inner) ps.reset()
    const terms = this.rt.terms
    for (const st of this.partitions.values()) for (const r of st.rows) for (const id of r) terms.release(id)
    for (const g of this.groups.values()) for (const id of g.ids) terms.release(id)
    for (const c of this.counts.values()) for (const id of c.ids) terms.release(id)
    this.partitions.clear()
    this.byPosition = []
    this.byMember.clear()
    this.partitionRows = 0
    this.groups.clear()
    this.emitted.clear()
    this.counts.clear()
    this.win?.clear()
    this.post.clear()
  }

  stateRows(): number {
    return this.partitionRows + this.groups.size + this.counts.size + (this.win?.size ?? 0) + this.post.size + this.inner.reduce((n, ps) => n + ps.stateRows(), 0)
  }

  footprint(): Record<string, number> {
    let acc = 0
    for (const g of this.groups.values()) for (const a of g.accs) acc += accSize(a)
    const out: Record<string, number> = { members: this.partitions.size, byMember: this.byMember.size, memberRows: this.partitionRows, groups: this.groups.size, accumulators: acc, counts: this.counts.size, window: this.win?.size ?? 0, post: this.post.size }
    for (const ps of this.inner) for (const [k, n] of Object.entries(ps.footprint())) out[k] = (out[k] ?? 0) + n
    return out
  }
}

/**
 * Expressions over rows (BIND, FILTER), evaluated by the store for every new row of a tick in one
 * query, and cached while the row is in (so its retraction is exact).
 */
class PostCache {
  private cache = new Map<string, { out: Row[]; n: number }>()

  constructor(
    private readonly view: MaintainedView,
    private readonly post: Post | undefined,
  ) {}

  get size() {
    return this.cache.size
  }

  clear() {
    this.cache.clear()
  }

  map(delta: ZSet<Row>): ZSet<Row> {
    if (!this.post) return delta
    const fresh: [string, Row][] = []
    for (const [k, r, w] of delta.entries()) if (w > 0 && !this.cache.has(k)) fresh.push([k, r])
    if (fresh.length) {
      const results = this.view.evaluate(this.post, fresh.map(([, r]) => r))
      fresh.forEach(([k], i) => this.cache.set(k, { out: results[i], n: 0 }))
    }
    const out = new ZSet<Row>()
    for (const [k, , w] of delta.entries()) {
      const c = this.cache.get(k)
      if (!c) throw new Error(`view <${this.view.iri}>: a row left that never came in`)
      c.n += w
      for (const r of c.out) out.add(mapKey(r), r, w)
      if (c.n <= 0) this.cache.delete(k)
    }
    return out
  }

  current(z: ZSet<Row>): ZSet<Row> {
    if (!this.post) return z
    const out = new ZSet<Row>()
    for (const [k, , w] of z.entries()) {
      const c = this.cache.get(k)
      for (const r of c?.out ?? []) out.add(mapKey(r), r, w)
    }
    return out
  }
}

/** ORDER BY with LIMIT / OFFSET: every candidate row in an ordered multiset; the rows inside [offset, offset + limit) are the output. */
class TopKState {
  set: OrderedMultiset<{ row: Row; key: string }>
  /** Rows now in the window, with how many of their copies. */
  window = new Map<string, { row: Row; n: number }>()
  /** Each window row's position (1-based, first copy). */
  positions = new Map<string, number>()

  constructor(
    private spec: NonNullable<MaintainedPlan['topk']>,
    terms: Terms,
  ) {
    const order = spec.order
    this.set = new OrderedMultiset((a, b) => {
      for (const o of order) {
        const c = compareOrder(terms, a.row.get(o.slot), b.row.get(o.slot))
        if (c) return o.desc ? -c : c
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    })
  }

  retune(spec: NonNullable<MaintainedPlan['topk']>) {
    this.spec = { ...this.spec, limit: spec.limit, offset: spec.offset }
  }

  get bounds(): [number, number] {
    const from = this.spec.offset
    return [from, this.spec.limit === undefined ? Infinity : from + this.spec.limit]
  }

  /** Apply a change of candidates; returns the change of the window. */
  apply(delta: ZSet<Row>, force = false): ZSet<Row> {
    const [, to] = this.bounds
    let reaches = force
    for (const [key, row, w] of delta.entries()) {
      const at = this.set.add({ row, key }, w)
      if (at < to) reaches = true
    }
    if (!reaches) return new ZSet()
    return this.refresh()
  }

  /** Read the window again; returns its change. */
  refresh(): ZSet<Row> {
    const [from, to] = this.bounds
    const next = new Map<string, { row: Row; n: number }>()
    const positions = new Map<string, number>()
    let pos = from
    for (const { value, n } of this.set.range(from, Math.min(to, this.set.size))) {
      next.set(value.key, { row: value.row, n })
      positions.set(value.key, pos - from + 1)
      pos += n
    }
    const out = new ZSet<Row>()
    for (const [k, e] of this.window) out.add(k, e.row, -e.n)
    for (const [k, e] of next) out.add(k, e.row, e.n)
    this.window = next
    this.positions = positions
    return out
  }

  clear() {
    this.set.clear()
    this.window.clear()
    this.positions.clear()
  }
}

/** SPARQL's ORDER BY order: unbound, blank nodes, IRIs, literals; numbers by value, dates by time, then text. */
function compareOrder(terms: Terms, a: Term | undefined, b: Term | undefined): number {
  if (!a || !b) return a ? 1 : b ? -1 : 0
  return compareTerms(terms, terms.id(a), terms.id(b))
}

export class MaintainedView implements ViewHandle {
  readonly figures: ViewFigures = { ticks: 0, rowsIn: 0, rowsOut: 0, ms: 0, lastRows: 0, lastMs: 0, partitions: 0, rebuilds: 0 }
  sampledAt?: number
  /** iv:deltaLog: the stream this view's ticks are recorded in, and the members it holds there. */
  deltaLog?: string
  private deltas: Quad[][] = []
  /** iv:whileShown: maintained only while this component (or an instance of this class) is shown. */
  whileShown?: string
  /** iv:materialize iv:Graph: a SELECT view writes its rows to the views graph (rs:). */
  materialize = false
  /** iv:materialize iv:Ephemeral: a CONSTRUCT view's triples go to subscribers only, not to the views graph. */
  ephemeral = false
  /** iv:materialize iv:ResultSet: whatever the query gives - rows, triples, an answer, an error - as a result set (runs.ts). */
  resultSet?: ResultSetWriter
  /** iv:strategy iv:OnRequest: run when defined (and shown), never stepped by a change to the data. */
  onRequest = false
  /** Run on request with iv:explain: the plan it would be maintained by (compiled, never built or evaluated). */
  explained?: ViewPlan
  /** iv:writeEach iv:Tick: a maintained result set is written in the tick that changed it, not at the next refresh. */
  eachTick = false
  /** The query text it runs (parameters put in): its result set's columns are read from it. */
  text = ''
  /** Run on request: a parameter with no value (it is not run). */
  missing?: string
  /** iv:reads: the views whose output it reads (it steps after them, and sees the views graph); iv:Everything, after every view. */
  reads: string[] = []
  readsViews = false
  /** iv:reads a rendering: it reads the derived graph too (ViewRuntime.derivedGraph), and is stepped again after the projections. */
  readsDerived = false
  params: Param[] = []
  paramNodes: Term[] = []
  suspended = false
  /** Its place in the step order (ViewRuntime.sort): a view after the views it reads. */
  pos = 0
  /** What the runtime's index filed it under (reach.ts). */
  filed?: Filed
  private parts: PartState[] = []
  private topk?: TopKState
  private orderPost?: PostCache
  private post?: PostCache
  /** Output rows (after everything) with weights; CONSTRUCT: each row's triples. */
  private outRows = new Map<string, { row: Row; n: number; quads: Quad[] }>()
  /** Materialized SELECT: each row's node and the index written for it. */
  private written = new Map<string, { quads: Quad[]; index?: number; node: NamedNode }>()
  /** Materialized SELECT: the result set's own triples (written once it is evaluated, even with no rows). */
  private header?: Quad[]
  private recomputed?: Map<string, Quad> | Map<string, Row>
  private listeners: ((d: ViewDelta) => void)[] = []
  /** Attributed views (Definition.hosted.attribute): output rows by focus, and who hears which foci changed. */
  private byFocus = new Map<string, Set<string>>()
  private fociListeners: ((foci: Set<string>) => void)[] = []
  /** The changes of the last ticks that changed the view (since()), and the tick from which they are complete. */
  private history: { tick: number; rows: ZSet<Row>; quads: ZSet<Quad> }[] = []
  private historyKeep = 0
  private complete: number
  private readonly activity: NamedNode

  constructor(
    readonly rt: ViewRuntime,
    readonly def: Definition,
    public plan: ViewPlan,
    readonly window?: string,
  ) {
    this.activity = rt.store.factory.namedNode(mint(def.iri, 'activity'))
    this.complete = rt.tickNo
    this.build()
  }

  get iri() {
    return this.def.iri
  }

  /** For an instance of a template: its focus ($this). */
  get focus() {
    return this.def.focus
  }

  private build() {
    const plan = this.plan
    if (plan.kind !== 'maintained') return
    this.parts = plan.parts.map((p) => new PartState(p, this))
    this.topk = plan.topk ? new TopKState(plan.topk, this.rt.terms) : undefined
    this.orderPost = plan.orderPost ? new PostCache(this, plan.orderPost) : undefined
    this.post = plan.post ? new PostCache(this, plan.post) : undefined
  }

  get strategy() {
    return this.onRequest ? ('on request' as const) : this.plan.kind === 'recompute' ? ('recompute' as const) : ('incremental' as const)
  }

  get fallback() {
    return this.plan.kind === 'recompute' ? this.plan.reason : undefined
  }

  /**
   * A parameter changed: retune in place - the partitions the new constants can change are
   * evaluated again (their difference flows through the operators), and the top-k moves its
   * window to a new LIMIT / OFFSET. False when the plan's structure differs: build it again.
   */
  retune(next: ViewPlan, params: Param[], out: ZSet<Quad>, now: number, removed: readonly Quad[] = []): boolean {
    const plan = this.plan
    if (plan.kind !== 'maintained' || next.kind !== 'maintained' || next.signature !== plan.signature || !!plan.topk !== !!next.topk) return false
    const before = this.planQuads()
    this.params = params
    this.plan = next
    const happened = blank()
    const union = new ZSet<Row>()
    this.parts.forEach((ps, i) => {
      const touched = ps.retarget(next.parts[i]!, now, happened, removed)
      if (touched === 'all' || touched.size) union.plus(ps.update(touched === 'all' ? undefined : touched, now, happened))
    })
    if (this.topk) {
      this.topk.retune(next.topk!)
      out.plus(this.output(this.ordered(union, true), happened, now, false))
    } else out.plus(this.output(union, happened, now, false))
    out.plus(before, -1).plus(this.planQuads())
    return true
  }

  /** The plan as data: the view's strategy, its operators, and its PROV-O activity. */
  planQuads(): ZSet<Quad> {
    const f = this.rt.store.factory
    const nn = (p: string) => f.namedNode(p)
    const g = this.rt.graph
    const v = nn(this.iri)
    const out = new ZSet<Quad>()
    const t = (s: NamedNode, p: string, o: Term) => {
      const q = f.quad(s, nn(p), o, g)
      out.add(quadKey(q), q)
    }
    t(v, IV + 'strategy', nn(IV + (this.onRequest ? 'OnRequest' : this.plan.kind === 'recompute' ? 'Recompute' : 'Incremental')))
    // Each node that names its query says which view runs it (iv:perQuery).
    for (const r of this.def.referrers ?? []) t(nn(r), IV + 'run', v)
    if (this.def.query) t(v, IV + 'instanceOf', nn(this.def.node)), t(v, IV + 'runOf', nn(this.def.query))
    t(this.activity, RDF_TYPE, nn(PROV.Activity))
    t(this.activity, PROV.used, v)
    if (this.def.focus) {
      t(v, IV + 'instanceOf', nn(this.def.node))
      t(v, IV + 'focus', nn(this.def.focus))
    }
    // Run on request and explained: the strategy it would get (iv:planned), and its operators or why it would be recomputed.
    const explained = this.onRequest ? this.explained : undefined
    if (explained) t(v, IV + 'planned', nn(IV + (explained.kind === 'recompute' ? 'Recompute' : 'Incremental')))
    const plan = explained ?? this.plan
    if (plan.kind === 'recompute') {
      if (!this.onRequest || explained) t(v, IV + 'fallback', f.literal(plan.reason))
      return out
    }
    const p = plan
    const ops: [string, string, string?][] = []
    for (const part of p.parts) {
      if (part.stream?.stream) t(this.activity, PROV.used, nn(part.stream.stream))
      ops.push(part.scan ? ['Scan', part.algebra.local] : ['Partition', part.algebra.local, part.keys.length ? part.keys.map((k) => '?' + k).join(' ') : '()'])
      if (part.window) ops.push(['Expire', WindowState.algebra(part.window)])
      ops.push([part.op.k === 'group' ? 'Group' : part.op.k === 'distinct' ? 'Distinct' : 'Project', part.algebra.op])
      if (part.algebra.post) ops.push(['Extend', part.algebra.post])
    }
    if (p.parts.length > 1) ops.push(['Union', `Union(${p.parts.length} parts)`])
    if (p.algebra.topk) ops.push(['TopK', p.algebra.topk])
    if (p.algebra.post) ops.push(['Extend', p.algebra.post])
    ops.push(['Sink', p.algebra.output ?? (this.materialize || this.resultSet ? 'Rows(rs:)' : 'Rows')])
    let prev: NamedNode | undefined
    ops.forEach(([kind, algebra, key], i) => {
      const op = nn(mint(this.iri, `op-${i + 1}`))
      t(v, IV + 'operator', op)
      t(op, RDF_TYPE, nn(IV + 'Operator'))
      t(op, IV + 'kind', nn(IV + kind))
      t(op, IV + 'algebra', f.literal(algebra))
      if (key) t(op, IV + 'partitionKey', f.literal(key))
      if (prev) t(op, IV + 'input', prev)
      prev = op
    })
    return out
  }

  /** Evaluate from the current inputs (start, or after a redefinition). */
  initial(now: number): ZSet<Quad> {
    // (For a build that finds the graphs a page needs: what a view for a node reads, a run on request
    // or one evaluated while it is shown, not the app's own, #721.)
    if (this.text && (this.onRequest || this.whileShown)) auditQuery(() => this.rt.prefixes() + '\n' + this.text, 'view')
    if (this.plan.kind === 'recompute') return this.recompute(true) ?? new ZSet()
    const happened = blank()
    const union = new ZSet<Row>()
    for (const ps of this.parts) union.plus(ps.all(now, happened))
    return this.output(this.ordered(union), happened, now, true)
  }

  /** One tick; undefined when the view had nothing to do. */
  step(changes: Delta, now: number): ZSet<Quad> | undefined {
    if (this.onRequest) return undefined
    if (this.plan.kind === 'recompute') {
      if (!changes.add.length && !changes.remove.length) return undefined
      // Exact dependencies where the query's patterns could be read: only a change it can see re-runs it.
      const deps = this.plan.deps
      if (deps && ![...changes.add, ...changes.remove].some((q) => deps.route(q).length)) return undefined
      return this.recompute(false)
    }
    const t0 = performance.now()
    const happened = blank()
    const union = new ZSet<Row>()
    let any = false
    for (const ps of this.parts) {
      if (ps.part.scan) {
        const rows = ps.scanned(changes, happened)
        if (rows.size) union.plus(rows), (any = true)
        continue
      }
      let touched = changes.add.length || changes.remove.length ? ps.touched(changes) : new Map<string, (Term | undefined)[]>()
      if (ps.inner.length && ps.stepDerived(changes, now, happened, touched === 'all' ? new Map() : touched) === 'all') touched = 'all'
      const win = ps.win
      if (win && (changes.add.length || changes.remove.length)) win.observe(changes)
      // A member whose timestamp moved has another bucket: its rows change.
      if (win && touched !== 'all' && ps.part.window!.bucketVar) for (const m of win.retimed) for (const k of ps.byMember.get(m) ?? []) touched.set(k, ps.partitions.get(k)!.key)
      if (touched !== 'all' && !touched.size && !win?.due(now)) continue
      any = true
      if (touched === 'all') {
        this.figures.rebuilds++
        this.rt.totals.rebuilds++
        union.plus(ps.update(undefined, now, happened))
      } else union.plus(ps.update(touched, now, happened))
    }
    if (!any) return undefined
    const out = this.output(this.ordered(union), happened, now, false)
    const ms = performance.now() - t0
    const work = happened.rowsIn + happened.groups.length + happened.rowsOut
    this.figures.ticks++
    this.figures.rowsIn += happened.rowsIn + happened.groups.length
    this.figures.rowsOut += happened.rowsOut
    this.figures.ms += ms
    this.figures.lastRows = work
    this.figures.lastMs = ms
    this.rt.totals.rowsIn += work
    if (this.deltaLog && (happened.groups.length || happened.rowsIn || happened.rowsOut)) this.logDelta(out, now, happened, work)
    return out
  }

  /** The union of the parts, through ORDER BY's keys and the top-k. */
  private ordered(union: ZSet<Row>, force = false): ZSet<Row> {
    if (!this.topk) return union
    const keyed = this.orderPost ? this.orderPost.map(union) : union
    return this.topk.apply(keyed, force)
  }

  /** Expressions after the top-k, then the output: CONSTRUCT triples, or SELECT rows. */
  private output(delta: ZSet<Row>, happened: Happened, now: number, initial: boolean): ZSet<Quad> {
    void now
    const plan = this.plan as MaintainedPlan
    const rows = this.post ? this.post.map(delta) : delta
    const out = new ZSet<Quad>()
    const rowDelta = new ZSet<Row>()
    const f = this.rt.store.factory
    const attribute = this.def.hosted?.attribute
    const changed = new Set<string>()
    for (const [k0, r0, w] of rows.entries()) {
      // SELECT: the projected variables; CONSTRUCT: the template over every variable.
      const row = plan.form === 'select' ? project(r0, plan.vars) : r0
      const k = plan.form === 'select' ? mapKey(row) : k0
      let e = this.outRows.get(k)
      if (!e) {
        const quads = plan.form === 'construct' ? this.withProvenance(plan.output ? plan.output(row) : instantiate(f, plan.template ?? [], row, this.rt.graph)) : []
        this.outRows.set(k, (e = { row, n: 0, quads }))
      }
      e.n += w
      happened.rowsOut += Math.abs(w)
      rowDelta.add(k, row, w)
      for (const q of e.quads) out.add(quadKey(q), q, w)
      const focus = attribute ? row.get(attribute)?.value : undefined
      if (focus !== undefined) {
        changed.add(focus)
        let keys = this.byFocus.get(focus)
        if (e.n > 0) {
          if (!keys) this.byFocus.set(focus, (keys = new Set()))
          keys.add(k)
        } else if (keys) {
          keys.delete(k)
          if (!keys.size) this.byFocus.delete(focus)
        }
      }
      if (e.n <= 0) this.outRows.delete(k)
    }
    if (changed.size) for (const l of this.fociListeners) l(changed)
    if (this.resultSet) {
      const written = new ZSet<Quad>()
      // Evaluated now, written now; a change after that, at the next refresh.
      if (initial || this.onRequest || this.eachTick) this.writeResultSet(written)
      else this.rt.markPending(this)
      this.notify(rowDelta, out)
      return written
    }
    if (plan.form === 'select' && this.materialize) this.writeRows(out)
    this.notify(rowDelta, out)
    return this.ephemeral ? new ZSet() : out
  }

  /**
   * A materialized SELECT's rows in the views graph, in the W3C result-set vocabulary:
   *   <view> a rs:ResultSet ; rs:resultVariable "v"… ; rs:solution <row> .
   *   <row> rs:binding <row>-v ; rs:index n (ORDER BY only) .   <row>-v rs:variable "v" ; rs:value ?value .
   * A row's node is keyed by its values (stable while they are), minted under the view - or,
   * for an instance of a template, under its focus, so rules on the focus can read it.
   */
  private writeRows(out: ZSet<Quad>) {
    const plan = this.plan as MaintainedPlan
    const f = this.rt.store.factory
    const nn = (x: string) => f.namedNode(x)
    const g = this.rt.graph
    const base = nn(this.iri)
    const int = (n: number) => f.literal(String(n), nn(NS.xsd + 'integer'))
    if (!this.header) {
      this.header = [f.quad(base, nn(RDF_TYPE), nn(RS + 'ResultSet'), g), ...plan.vars.map((v) => f.quad(base, nn(RS + 'resultVariable'), f.literal(v), g))]
      for (const q of this.header) out.add(quadKey(q), q, 1)
    }
    const seen = new Set<string>()
    for (const [k, e] of this.outRows) {
      seen.add(k)
      const index = this.topk ? this.topkIndex(e.row) : undefined
      const had = this.written.get(k)
      if (had && had.index === index) continue
      if (had) {
        if (had.index !== undefined) out.add(quadKey(f.quad(had.node, nn(RS + 'index'), int(had.index), g)), f.quad(had.node, nn(RS + 'index'), int(had.index), g), -1)
        if (index !== undefined) out.add(quadKey(f.quad(had.node, nn(RS + 'index'), int(index), g)), f.quad(had.node, nn(RS + 'index'), int(index), g), 1)
        had.index = index
        continue
      }
      const node = nn(this.iri + (this.iri.includes('/~') ? '-' : '/~row-') + md5(k).slice(0, 12))
      const quads = [f.quad(base, nn(RS + 'solution'), node, g)]
      for (const [v, t] of e.row) {
        const b = nn(node.value + '-' + v)
        quads.push(f.quad(node, nn(RS + 'binding'), b, g), f.quad(b, nn(RS + 'variable'), f.literal(v), g), f.quad(b, nn(RS + 'value'), t, g))
      }
      if (e.n > 1) quads.push(f.quad(node, nn(IV + 'multiplicity'), int(e.n), g))
      for (const q of quads) out.add(quadKey(q), q, 1)
      if (index !== undefined) out.add(quadKey(f.quad(node, nn(RS + 'index'), int(index), g)), f.quad(node, nn(RS + 'index'), int(index), g), 1)
      this.written.set(k, { quads, index, node })
    }
    for (const [k, w] of [...this.written]) {
      if (seen.has(k)) continue
      for (const q of w.quads) out.add(quadKey(q), q, -1)
      if (w.index !== undefined) out.add(quadKey(f.quad(w.node, nn(RS + 'index'), int(w.index), g)), f.quad(w.node, nn(RS + 'index'), int(w.index), g), -1)
      this.written.delete(k)
    }
  }

  /** A recomputed result set's run: the query, into its rows. */
  private runInto(out: ZSet<Quad>, run: ReturnType<ViewRuntime['runner']>) {
    const p = this.plan as Extract<ViewPlan, { kind: 'recompute' }>
    const result: RunResult = this.missing !== undefined ? { kind: 'error', message: `The parameter $${this.missing} has no value.` } : runQuery(run, p.query, p.form === 'construct')
    this.recomputed = result.kind === 'rows' ? new Map(result.rows.map((r, i) => [i + '|' + mapKey(r), r])) : result.kind === 'triples' ? new Map(result.quads.map((q) => [quadKey(q), q])) : undefined
    this.resultSet!.write(resultSetQuads(this.rt.store.factory, this.rt.graph, this.iri, result), out, result)
  }

  /** Write the result set as the view holds it now (a recomputed one: run its query). */
  writeResultSet(out: ZSet<Quad>) {
    if (!this.resultSet) return
    this.rt.unpend(this)
    if (this.plan.kind === 'recompute') {
      const t0 = performance.now()
      const derived = this.onRequest ? this.rt.derivedFor?.(this.def.referrers ?? []) : undefined
      this.runInto(out, this.rt.runner({ readsViews: this.readsViews || this.onRequest, readsDerived: this.readsDerived }, derived ? [derived] : []))
      if (!this.onRequest) {
        const ms = performance.now() - t0
        this.figures.ticks++
        this.figures.ms += ms
        this.figures.lastMs = ms
      }
      return
    }
    const plan = this.plan
    const result: RunResult = plan.form === 'select' ? { kind: 'rows', vars: resultColumns(this.text, this.rows()), rows: this.sortedOutput() } : { kind: 'triples', quads: this.quads() }
    this.resultSet.write(resultSetQuads(this.rt.store.factory, this.rt.graph, this.iri, result), out, result)
  }

  orderedRows(): Row[] {
    return this.plan.kind === 'recompute' ? this.rows() : this.sortedOutput()
  }

  /** The output rows in their order: ORDER BY's (the top-k's positions), else by their values; a row n times, n times. */
  private sortedOutput(): Row[] {
    const plan = this.plan as MaintainedPlan
    const at = new Map<string, number>()
    if (this.topk) for (const [k, e] of this.topk.window) at.set(mapKey(project(e.row, plan.vars)), this.topk.positions.get(k) ?? Infinity)
    const entries = [...this.outRows.entries()].map(([k, e]) => ({ k, e, pos: at.get(mapKey(e.row)) ?? Infinity }))
    entries.sort((a, b) => a.pos - b.pos || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    return entries.flatMap(({ e }) => Array.from({ length: Math.max(0, e.n) }, () => e.row))
  }

  private topkIndex(row: Row): number | undefined {
    if (!this.topk) return undefined
    for (const [k, e] of this.topk.window) if (mapKey(project(e.row, (this.plan as MaintainedPlan).vars)) === mapKey(row)) return this.topk.positions.get(k)
    return undefined
  }

  index(row: Row): number | undefined {
    return this.topkIndex(row)
  }

  /** Evaluate expressions (BIND, FILTER) over rows with the store: one query for all of them. */
  evaluate(post: Post, rows: Row[]): Row[][] {
    const vars = post.inputs
    // Blank nodes (VALUES cannot hold them) go in as IRIs of their own and come back.
    const blanks = new Map<string, Term>()
    const term = (t: Term | undefined) => {
      if (t?.termType !== 'BlankNode') return sparqlTerm(t)
      const iri = `urn:semblance:blank:${encodeURIComponent(t.value)}`
      blanks.set(iri, t)
      return `<${iri}>`
    }
    const values = rows.map((r, i) => `(${i} ${vars.map((v) => term(r.get(v))).join(' ')})`).join(' ')
    const query = `${post.prologue ?? ''}SELECT * WHERE {\n  VALUES (?__i ${vars.map((v) => '?' + v).join(' ')}) { ${values} }\n${post.values ? `  ${post.values}\n` : ''}${post.binds.map((b) => `  BIND(${b.expr} AS ?${b.as})`).join('\n')}\n${post.filters.map((x) => `  FILTER(${x})`).join('\n')}\n}`
    const out: Row[][] = rows.map(() => [])
    for (const r of this.rt.runner(this).select(query)) {
      const i = Number(r.get('__i')!.value)
      r.delete('__i')
      if (blanks.size) for (const [k, t] of r) if (t.termType === 'NamedNode' && blanks.has(t.value)) r.set(k, blanks.get(t.value)!)
      out[i]!.push(r)
    }
    return out
  }

  /**
   * iv:deltaLog: one member per tick that changed the view - what came in (partitions appended,
   * retired, changed, aged out of the window), which groups changed and how, and the work it
   * took against what a re-run reads - so a page can show each step. Keeps the newest few
   * (the log's ldes:amount, default 12).
   */
  private logDelta(out: ZSet<Quad>, now: number, happened: Happened, work: number) {
    const f = this.rt.store.factory
    const nn = (x: string) => f.namedNode(x)
    const g = this.rt.graph
    const log = nn(this.deltaLog!)
    const tick = nn(mint(this.deltaLog!, `${encodeURIComponent(localName(this.iri))}-${this.rt.tickNo}`))
    const int = (n: number) => f.literal(String(n), nn(NS.xsd + 'integer'))
    const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
    const came = [
      happened.appended && `+${plural(happened.appended, 'member')}`,
      happened.retired && `−${plural(happened.retired, 'member')} retired`,
      happened.expired && `−${plural(happened.expired, 'member')} aged out`,
      happened.changed && `${plural(happened.changed, 'member')} changed`,
    ].filter(Boolean)
    const changes = happened.groups
    const shown = changes.slice(0, 3).map((c) => `${c.key}: ${c.before?.value ?? '–'} → ${c.after?.value ?? '–'}`)
    if (changes.length > 3) shown.push(`${changes.length - 3} more`)
    if (!changes.length && happened.rowsOut) shown.push(`${plural(happened.rowsOut, 'row')} out`)
    const quads = [
      f.quad(log, nn(NS.tree + 'member'), tick, g),
      f.quad(tick, nn(RDF_TYPE), nn(IV + 'Delta'), g),
      f.quad(tick, nn(IV + 'view'), nn(this.iri), g),
      f.quad(tick, nn(IV + 'tick'), int(this.rt.tickNo), g),
      f.quad(tick, nn(IV + 'at'), f.literal(new Date(now).toISOString(), nn(NS.xsd + 'dateTime')), g),
      f.quad(tick, nn(IV + 'came'), f.literal(came.join(', ') || 'nothing came in'), g),
      f.quad(tick, nn(IV + 'changed'), f.literal(shown.join('; ') || 'no group changed'), g),
      f.quad(tick, nn(IV + 'entered'), int(happened.appended), g),
      f.quad(tick, nn(IV + 'left'), int(happened.retired + happened.expired), g),
      f.quad(tick, nn(IV + 'work'), int(work), g),
      f.quad(tick, nn(IV + 'inputRows'), int(this.inputRows()), g),
    ]
    // With iv:recordsChanges on the log, the tick's triples themselves: what came and went, as
    // rdf:Statement nodes, so a reader can catch up from a tick number with SPARQL alone.
    if (this.rt.store.match(log, nn(IV + 'recordsChanges'), null).some((q) => q.object.value === 'true')) {
      let i = 0
      for (const [, q, w] of [...out.entries()]) {
        const st = nn(`${tick.value}-${w > 0 ? 'a' : 'r'}${i++}`)
        quads.push(
          f.quad(tick, nn(IV + (w > 0 ? 'added' : 'removed')), st, g),
          f.quad(st, nn(RDF_TYPE), nn(NS.rdf + 'Statement'), g),
          f.quad(st, nn(NS.rdf + 'subject'), q.subject as NamedNode, g),
          f.quad(st, nn(NS.rdf + 'predicate'), q.predicate as NamedNode, g),
          f.quad(st, nn(NS.rdf + 'object'), q.object as NamedNode, g),
        )
      }
    }
    for (const q of quads) out.add(quadKey(q), q, 1)
    this.deltas.push(quads)
    const keep = this.rt.retained(this.deltaLog!) ?? 12
    while (this.deltas.length > keep) for (const q of this.deltas.shift()!) out.add(quadKey(q), q, -1)
  }

  /** Subjects the view types were generated by its activity; others it decorates were influenced. */
  private withProvenance(quads: Quad[]): Quad[] {
    // A hosted view's output is someone else's data (what a policy stores), not the views graph's.
    if (this.def.hosted || this.resultSet) return quads
    const f = this.rt.store.factory
    const typed = new Set(quads.filter((q) => q.predicate.value === RDF_TYPE).map((q) => q.subject.value))
    const subjects = new Map(quads.map((q) => [q.subject.value, q.subject]))
    const out = [...quads]
    for (const [s, node] of subjects) out.push(f.quad(node, f.namedNode(typed.has(s) ? PROV.wasGeneratedBy : PROV.wasInfluencedBy), this.activity, this.rt.graph))
    return out
  }

  private recompute(initial: boolean): ZSet<Quad> | undefined {
    const p = this.plan as Extract<ViewPlan, { kind: 'recompute' }>
    const t0 = performance.now()
    const derived = this.onRequest ? this.rt.derivedFor?.(this.def.referrers ?? []) : undefined
    // A run on request reads everything a rule's query would: other views' output and what rules derive.
    const run = this.rt.runner({ readsViews: this.readsViews || this.onRequest, readsDerived: this.readsDerived }, derived ? [derived] : [])
    const out = new ZSet<Quad>()
    const rowDelta = new ZSet<Row>()
    if (this.resultSet) {
      // Followed, it runs at the next refresh, once for every change since.
      if (!initial && !this.onRequest && !this.eachTick) {
        this.rt.markPending(this)
        return out
      }
      this.runInto(out, run)
      const ms = performance.now() - t0
      if (!initial) {
        this.figures.ticks++
        this.figures.ms += ms
        this.figures.lastMs = ms
      }
      return out
    }
    if (p.form === 'construct') {
      const next = new Map(this.withProvenance(run.construct(p.query)).map((q) => [quadKey(q), q]))
      const prev = (this.recomputed as Map<string, Quad> | undefined) ?? new Map()
      for (const [k, q] of prev) if (!next.has(k)) out.add(k, q, -1)
      for (const [k, q] of next) if (!prev.has(k)) out.add(k, q, 1)
      this.recomputed = next
      if (this.ephemeral) {
        this.notify(rowDelta, out)
        return new ZSet()
      }
    } else {
      const next = new Map<string, Row>()
      const counts = new ZSet<Row>()
      for (const r of run.select(p.query)) counts.add(mapKey(r), r, 1)
      const prev = (this.recomputed as Map<string, Row> | undefined) ?? new Map()
      const prevCounts = new ZSet<Row>()
      for (const [k, r] of prev) prevCounts.add(k.slice(k.indexOf('|') + 1), r, 1)
      rowDelta.plus(counts).plus(prevCounts, -1)
      for (const [k, r, w] of counts.entries()) for (let i = 0; i < w; i++) next.set(i + '|' + k, r)
      this.recomputed = next
    }
    const ms = performance.now() - t0
    if (!initial) {
      this.figures.ticks++
      this.figures.ms += ms
      this.figures.lastMs = ms
    }
    this.notify(rowDelta, out)
    return out
  }

  /** How many of the view's solutions give each output triple: what is a triple of the output (a set). */
  private quadCounts = new Map<string, number>()

  private notify(rows: ZSet<Row>, weighted: ZSet<Quad>, set = false) {
    // Readers get the output's change as a set: a triple comes when its first solution does, goes with its last.
    const quads = set ? weighted : new ZSet<Quad>()
    if (!set)
      for (const [k, q, w] of weighted.entries()) {
        const before = this.quadCounts.get(k) ?? 0
        const after = before + w
        if (after > 0) this.quadCounts.set(k, after)
        else this.quadCounts.delete(k)
        if (before <= 0 && after > 0) quads.add(k, q, 1)
        else if (before > 0 && after <= 0) quads.add(k, q, -1)
      }
    if (!rows.size && !quads.size) return
    if (this.historyKeep) {
      const tick = this.rt.tickNo
      let last = this.history[this.history.length - 1]
      if (last?.tick !== tick) this.history.push((last = { tick, rows: new ZSet(), quads: new ZSet() }))
      last.rows.plus(rows)
      last.quads.plus(quads)
      while (this.history.length > this.historyKeep) this.complete = this.history.shift()!.tick
    } else this.complete = this.rt.tickNo
    for (const l of this.listeners) l(this.plan.form === 'select' ? { rows } : { quads })
  }

  /** An attributed view's output for one focus (its rows' triples, once each). */
  quadsFor(focus: string): Quad[] {
    const seen = new Map<string, Quad>()
    for (const k of this.byFocus.get(focus) ?? []) for (const q of this.outRows.get(k)?.quads ?? []) seen.set(quadKey(q), q)
    return [...seen.values()]
  }

  /** Hear which foci an attributed view's output changed for. */
  onFoci(fn: (foci: Set<string>) => void): () => void {
    this.fociListeners.push(fn)
    return () => (this.fociListeners = this.fociListeners.filter((x) => x !== fn))
  }

  keepHistory(ticks: number): void {
    this.historyKeep = Math.max(this.historyKeep, ticks)
  }

  since(tick: number): ViewChange | undefined {
    if (tick < this.complete) return undefined
    const out: ViewChange = { tick: this.rt.tickNo, rows: new ZSet(), quads: new ZSet() }
    for (const h of this.history) {
      if (h.tick <= tick) continue
      out.rows.plus(h.rows)
      out.quads.plus(h.quads)
    }
    return out
  }

  /** The current output as one change (a reader starting from nothing). */
  snapshot(): ViewChange {
    const out: ViewChange = { tick: this.rt.tickNo, rows: new ZSet(), quads: new ZSet() }
    for (const r of this.rows()) out.rows.add(mapKey(r), r, 1)
    for (const q of this.outputQuads()) out.quads.add(quadKey(q), q, 1)
    return out
  }

  /** Every triple the view's output holds now (a materialized SELECT's rs: rows too). */
  outputQuads(): Quad[] {
    if (this.resultSet) return this.resultSet.quads()
    if (this.plan.form === 'construct') return this.quads()
    const out: Quad[] = [...(this.header ?? [])]
    const f = this.rt.store.factory
    for (const w of this.written.values()) {
      for (const q of w.quads) out.push(q)
      if (w.index !== undefined) out.push(f.quad(w.node, f.namedNode(RS + 'index'), f.literal(String(w.index), f.namedNode(NS.xsd + 'integer')), this.rt.graph))
    }
    return out
  }

  /** What leaves when the view is emptied (a rebuild, a redefinition): the current output, negated. */
  private retractAll() {
    const now = this.snapshot()
    this.quadCounts.clear()
    this.notify(now.rows.negate(), now.quads.negate(), true)
  }

  /** Evaluate again from the inputs (after a suspension): the change is the difference. */
  rebuild(now: number): ZSet<Quad> {
    const out = new ZSet<Quad>()
    this.retractAll()
    this.reset(out)
    this.recomputed = undefined
    return out.plus(this.initial(now))
  }

  /** Retract everything (the view is redefined or removed). */
  drop(out: ZSet<Quad>) {
    this.retractAll()
    out.plus(this.planQuads(), -1)
    for (const quads of this.deltas) for (const q of quads) out.add(quadKey(q), q, -1)
    this.deltas = []
    this.reset(out)
  }

  private reset(out: ZSet<Quad>) {
    this.resultSet?.clear(out)
    this.rt.unpend(this)
    if (!this.ephemeral && !this.resultSet) for (const q of this.quads()) out.add(quadKey(q), q, -1)
    if (this.plan.kind === 'maintained' && this.plan.form === 'select') {
      const f = this.rt.store.factory
      for (const w of this.written.values()) {
        for (const q of w.quads) out.add(quadKey(q), q, -1)
        if (w.index !== undefined) {
          const q = f.quad(w.node, f.namedNode(RS + 'index'), f.literal(String(w.index), f.namedNode(NS.xsd + 'integer')), this.rt.graph)
          out.add(quadKey(q), q, -1)
        }
      }
      for (const q of this.header ?? []) out.add(quadKey(q), q, -1)
      this.header = undefined
    }
    this.written.clear()
    // An attributed view's foci all lose their output (the engine hears it).
    if (this.byFocus.size) {
      const foci = new Set(this.byFocus.keys())
      this.byFocus.clear()
      for (const l of this.fociListeners) l(foci)
    }
    for (const ps of this.parts) ps.reset()
    this.topk?.clear()
    this.orderPost?.clear()
    this.post?.clear()
    this.outRows.clear()
  }

  rows(): Row[] {
    if (this.plan.kind === 'recompute') return this.plan.form === 'select' ? [...((this.recomputed as Map<string, Row>) ?? new Map()).values()] : []
    const out: Row[] = []
    for (const e of this.outRows.values()) for (let i = 0; i < e.n; i++) out.push(e.row)
    return out
  }

  quads(): Quad[] {
    if (this.plan.kind === 'recompute') return this.plan.form === 'construct' ? [...((this.recomputed as Map<string, Quad>) ?? new Map()).values()] : []
    const seen = new Map<string, Quad>()
    for (const e of this.outRows.values()) for (const q of e.quads) seen.set(quadKey(q), q)
    return [...seen.values()]
  }

  subscribe(fn: (d: ViewDelta) => void, opts: { replay?: boolean } = {}): () => void {
    this.listeners.push(fn)
    if (opts.replay) {
      const rows = new ZSet<Row>()
      for (const r of this.rows()) rows.add(mapKey(r), r, 1)
      const quads = new ZSet<Quad>()
      for (const q of this.quads()) quads.add(quadKey(q), q, 1)
      fn(this.plan.form === 'select' ? { rows } : { quads })
    }
    return () => (this.listeners = this.listeners.filter((l) => l !== fn))
  }

  footprint(): Record<string, number> {
    const out: Record<string, number> = { recomputed: this.recomputed?.size ?? 0, topk: this.topk?.set.count ?? 0, out: this.outRows.size, written: this.written.size }
    for (const ps of this.parts) for (const [k, n] of Object.entries(ps.footprint())) out[k] = (out[k] ?? 0) + n
    return out
  }

  /** Rows of state: partition rows, groups, counts, window entries, cached expressions, top-k candidates (or a recomputed result). */
  stateRows(): number {
    let n = (this.recomputed?.size ?? 0) + (this.topk?.set.count ?? 0) + (this.orderPost?.size ?? 0) + (this.post?.size ?? 0)
    for (const ps of this.parts) n += ps.stateRows()
    return n
  }

  /** Event-time windows: members that arrived behind the watermark (undefined without one). */
  lateMembers(): number | undefined {
    const wins = this.parts.flatMap((ps) => (ps.win?.spec.eventTime ? [ps.win] : []))
    return wins.length ? wins.reduce((n, w) => n + w.late, 0) : undefined
  }

  /** Rows a from-scratch evaluation reads: the partitions' rows (for the figures). */
  inputRows(): number {
    let n = 0
    for (const ps of this.parts) n += ps.partitionRows
    return n
  }

  nextExpiry(): number | undefined {
    let next: number | undefined
    for (const ps of this.parts) {
      const at = ps.win?.nextExpiry()
      if (at !== undefined && (next === undefined || at < next)) next = at
    }
    return next
  }

  /** Evaluate the view's query from scratch (the oracle). */
  fromScratch(now: number): (Quad | Row)[] {
    const run = this.rt.runner(this)
    const query = this.plan.kind === 'recompute' ? this.plan.query : this.plan.reference?.(now)
    if (!query) return []
    try {
      const result = (this.plan.form === 'construct' ? run.construct(query) : run.select(query)) as unknown
      return Array.isArray(result) ? result : []
    } catch (e) {
      // A run that fails is the result of a result set (iv:error); of any other view, a failure.
      if (this.resultSet) return []
      throw e
    }
  }

  /** undefined when the maintained result equals the from-scratch one; else what differs. */
  compare(now: number): string | undefined {
    // A result set holding an answer or an error has no rows to compare.
    if (this.onRequest || (this.resultSet?.last && this.resultSet.last.kind !== 'rows' && this.resultSet.last.kind !== 'triples')) return undefined
    const query = this.plan.kind === 'recompute' ? this.plan.query : this.plan.reference?.(now)
    if (!query) return undefined
    const expected = new ZSet<string>()
    const actual = new ZSet<string>()
    const unordered = this.plan.kind === 'maintained' ? this.plan.unordered : undefined
    const normQuad = (q: Quad) => normQuadIn(q, unordered)
    const normRow = (r: Row) => normRowIn(r, unordered)
    if (this.plan.form === 'construct') {
      // CONSTRUCT results are sets; provenance is the view's own decoration.
      const isProv = (q: Quad) => q.predicate.value === PROV.wasGeneratedBy || q.predicate.value === PROV.wasInfluencedBy
      for (const k of new Set((this.fromScratch(now) as Quad[]).filter((q) => !isProv(q)).map(normQuad))) expected.add(k, '', 1)
      for (const k of new Set(this.quads().filter((q) => !isProv(q)).map(normQuad))) actual.add(k, '', 1)
    } else {
      const scratch = this.fromScratch(now) as Row[]
      const reduced = this.plan.kind === 'maintained' && this.plan.reduced
      for (const r of reduced ? [...new Map(scratch.map((x) => [normRow(x), x])).values()] : scratch) expected.add(normRow(r), '', 1)
      for (const r of this.rows()) actual.add(normRow(r), '', 1)
      // Ordered views: positions too, where the order is total (no ties among the expected rows).
      const plan = this.plan
      if (plan.kind === 'maintained' && plan.topk && !plan.orderPost && plan.topk.order.every((o) => plan.vars.includes(o.slot))) {
        const orderKey = (r: Row) => plan.topk!.order.map((o) => (r.get(o.slot) ? termKey(r.get(o.slot)!) : '')).join(' ')
        const counts = new Map<string, number>()
        for (const r of scratch) counts.set(orderKey(r), (counts.get(orderKey(r)) ?? 0) + 1)
        for (let i = 0; i < scratch.length; i++) {
          if (counts.get(orderKey(scratch[i]!))! > 1) continue
          const at = this.index(project(scratch[i]!, plan.vars))
          if (at !== undefined && at !== i + 1) return `row ${normRow(scratch[i]!)} is at ${at}, from scratch at ${i + 1}`
        }
      }
    }
    const diff = new ZSet<string>().plus(actual).plus(expected, -1)
    if (!diff.size) return undefined
    return [...diff.entries()].slice(0, 6).map(([k, , w]) => `${w > 0 ? 'extra' : 'missing'} ${k}`).join('; ')
  }
}

const blank = (): Happened => ({ appended: 0, retired: 0, changed: 0, expired: 0, groups: [], rowsIn: 0, rowsOut: 0 })

/** A row with only the given variables. */
function project(r: Row, vars: string[]): Row {
  const out: Row = new Map()
  for (const v of vars) {
    const t = r.get(v)
    if (t) out.set(v, t)
  }
  return out
}

/** A CONSTRUCT template over one row: triples with an unbound (or ill-placed) term are dropped. */
function instantiate(f: import('../store/types.ts').Factory, template: Triple[], row: Row, g: Term): Quad[] {
  const term = (n: Node | Triple['p']): Term | undefined => {
    switch (n.k) {
      case 'var':
        return row.get(n.v)
      case 'iri':
        return f.namedNode(n.v)
      case 'link':
        return f.namedNode(n.iri)
      case 'lit':
        return n.lang ? f.literal(n.value, n.lang) : f.literal(n.value, n.dt ? f.namedNode(n.dt) : undefined)
      default:
        return undefined
    }
  }
  const out: Quad[] = []
  for (const t of template) {
    const s = term(t.s)
    const p = term(t.p)
    const o = term(t.o)
    if (!s || !p || !o || s.termType === 'Literal' || p.termType !== 'NamedNode') continue
    out.push(f.quad(s as NamedNode, p, o, g as NamedNode))
  }
  return out
}

/** A group's key, readably: local names of IRIs, values of literals. */
function groupLabel(terms: (Term | undefined)[]): string {
  return terms.map((t) => (!t ? '–' : t.termType === 'NamedNode' ? localName(t.value) : t.value)).join(' · ')
}

function sameRows(a: number[][], b: number[][]): boolean {
  if (a.length !== b.length) return false
  const ka = a.map(rowKey).sort()
  const kb = b.map(rowKey).sort()
  return ka.every((k, i) => k === kb[i])
}

export const mapKey = (row: Row) =>
  [...row.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, t]) => `${k}=${termKey(t)}`)
    .join(' ')

/**
 * Numeric literals compare by value (lexical forms differ between engines): integers and
 * decimals exactly, in their canonical text; floats and doubles to 12 digits (their sums depend
 * on the order of addition).
 */
export function normTerm(t: Term, unordered?: string): string {
  if (t.termType === 'Literal' && NUMERIC.has(t.datatype.value)) {
    const exact = exactValue(t.value, t.datatype.value)
    if (exact !== undefined) return `${decimalText(exact)}^^numeric`
    if (!Number.isNaN(Number(t.value))) return `${Number(Number(t.value).toPrecision(12))}^^numeric`
  }
  // A GROUP_CONCAT: its parts, in any order.
  if (unordered !== undefined && t.termType === 'Literal') return (t.language ? '@' + t.language : '^^' + t.datatype.value) + ' parts:' + (unordered ? t.value.split(unordered) : [...t.value]).sort().join('\u0000')
  return termKey(t)
}
const normQuadIn = (q: Quad, unordered?: Map<string, string>) => `${normTerm(q.subject)} ${q.predicate.value} ${normTerm(q.object, unordered?.get(q.predicate.value))}`
const normRowIn = (r: Row, unordered?: Map<string, string>) =>
  [...r.entries()]
    .filter(([k]) => !k.startsWith('__'))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, t]) => `${k}=${normTerm(t, unordered?.get(k))}`)
    .join(' ')

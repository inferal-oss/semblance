import type { NamedNode, Quad, Quad_Graph, Quad_Object, Quad_Predicate, Quad_Subject, Term } from '@rdfjs/types'
import { readRetired, type Retired, retiredIn } from '../retired.ts'
import { H, L10N, NS, PROV, RDF_TYPE, RDFS_SUBCLASS, SEM } from '../ns.ts'
import { type Delta, mint, mintedUnder, owningFocus, quadKey, termKey } from '../rdf.ts'
import { QueryInterrupted, storeFailure, type GraphStore } from '../store/types.ts'
import { createContext, type FnRule, formatLocale, LANGUAGE, languageChain, type RuleContext } from './context.ts'
import { matchesRead, type ReadPattern } from '../sparql-reads.ts'
import { bindMember, loadRules, MEMBER_VARIABLE, type Rule, ruleDefinition, type Selection, selectRules, superclasses } from './rules.ts'
import type { Watchdog } from './watchdog.ts'
import { Parked } from './parked.ts'
import { ExactIndex, ruleDepsCached } from './exact.ts'
import type { Lookup } from '../view/deps.ts'
import { probeLookup } from '../view/lookup.ts'
import * as small from '../small.ts'
import type { SmallMap, SmallSet } from '../small.ts'

export interface EngineOptions {
  modality: string
  layers?: Iterable<string>
  prefer?: 'sparql' | 'function'
  functions?: Record<string, FnRule>
  /**
   * Record PROV-O provenance for every derived node (see ontology/layers/provenance.ttl).
   * 'onDemand': from the first evaluation of a rule that reads it (a rendering whose SPARQL names
   * the PROV-O namespace: an inspector, a provenance card), for everything derived so far too.
   * Nothing rendered differs; a first projection that shows no provenance does not pay for it.
   */
  provenance?: boolean | 'onDemand'
  /** Evaluate a SPARQL rule once for all dirty foci when at least this many are dirty. */
  bulkThreshold?: number
  /** Distinguishes engines sharing a store; names the derived graph. */
  name?: string
  /** Further named graphs rules read as input (e.g. the change-log LDES). */
  inputGraphs?: string[]
  /** The viewer's languages, most preferred first (see util.text and the localization layer). */
  languages?: string[]
  /**
   * SPARQL rules get their dependencies from their own patterns (exact.ts) instead of what they
   * declare (sem:follows, sem:watches, sem:readsMinted, "every triple about the focus"). Default:
   * the environment's SEMBLANCE_EXACT_DEPS ("1" on), else off.
   */
  exactDependencies?: boolean
  /**
   * Maintain a rule as a view (iv:strategy iv:Incremental): the runtime hosts its query, partitioned
   * by ?this, and hands back its output per focus. Undefined (or no view): it is evaluated as usual.
   */
  maintain?: (rule: Rule, query: string) => MaintainedRule | undefined
}

/** A rule maintained as a view (EngineOptions.maintain). */
export interface MaintainedRule {
  quads(focus: string): Quad[]
  onChange(fn: (foci: Set<string>) => void): () => void
  dispose(): void
}

export interface EngineStats {
  /** Time and (rule, focus) evaluations per rule IRI. */
  byRule: Map<string, { runs: number; ms: number }>
  ruleRuns: number
  queries: number
  bulkQueries: number
  fnCalls: number
  derivedAdded: number
  derivedRemoved: number
  /** (rule, focus) outputs read from a maintained rule's view instead of evaluated. */
  maintained?: number
  /** Exact dependencies: probes run (one per rule a changed triple routes to), and foci they dirtied. */
  probes?: number
  probed?: number
}

type Listener = (delta: Delta) => void

/** A (rule, focus) pair that follows queries: the triple patterns they read. */
interface Follower {
  rule: Rule
  focus: string
  reads: ReadPattern[]
}

const warn = (msg: string) => console.warn(`[semblance] ${msg}`)

/**
 * Errors a rule threw that the engine contained: the run finished without the pair that threw,
 * which keeps what it last recorded and is due again when its input changes (Engine.evaluateGuarded).
 * The engine is as consistent as before; nothing needs deriving again.
 */
const contained = new WeakSet<object>()

/** Whether an engine contained this error (see `contained`): a rule failed, and the engine stayed consistent. */
export function containedError(e: unknown): boolean {
  return !!e && typeof e === 'object' && contained.has(e)
}

/** Throw a run's first error (Engine.evaluateGuarded), once the run has reported its change: contained. */
function rethrow(failure: { error: unknown } | undefined) {
  if (!failure) return
  if (failure.error && typeof failure.error === 'object') contained.add(failure.error)
  throw failure.error
}

/** Whether an error is a query the store's deadline stopped (QueryInterrupted, or an engine error with `interrupted`). */
const interruption = (e: unknown): boolean => e instanceof QueryInterrupted || (e as { interrupted?: boolean } | undefined)?.interrupted === true

/** A store's error, about a rule; an interruption (the store's deadline) stays one. */
function ruleError(rule: Rule, e: unknown, store: GraphStore, query: string): Error {
  if (interruption(e)) return e instanceof QueryInterrupted ? e : new QueryInterrupted(`SPARQL rule <${rule.iri}> was interrupted: ${(e as Error).message}`)
  return new Error(`SPARQL rule <${rule.iri}> failed: ${storeFailure(store, e, query)}`, { cause: e })
}

/** Foci of a rule batch a suspended run did not evaluate; `interrupted` when a query was cut off by the store's deadline. */
interface Leftover {
  foci: Set<string>
  interrupted: boolean
}

/**
 * Member-wise rules (sem:forEach) evaluate per (focus, member); the pair is keyed
 * as "focus member" (a space never occurs in an IRI).
 */
const SEP = ' '
/** A step to more nodes than this is a many-valued one: names walks the rest of its path back from the predicate. */
const WIDE_STEP = 8
/** A followed predicate with more values than this is not listed in an activity's prov:used: its focus stands for them. */
const LISTED_FOLLOWS = 8
/** How many foci of a rule one step of a re-read evaluates (Engine.reread). */
const REREAD_SLICE = 64
const focusOf = (key: string) => {
  const i = key.indexOf(SEP)
  return i < 0 ? key : key.slice(0, i)
}
/** Prefixes a minting focus in Engine.started (not an IRI: a NUL never occurs in one). */
const MINTER = '\0'
const memberOf = (key: string) => {
  const i = key.indexOf(SEP)
  return i < 0 ? undefined : key.slice(i + 1)
}

/** Triples about a focus that never invalidate it: its placement and its provenance. */
const isPlacementOrProvenance = (p: string) => p.startsWith(H.ns) || p.startsWith(NS.ord) || p.startsWith(NS.prov) || p === SEM.orderKey

/**
 * Incremental, stratified projection of a component graph into RDF/HTML.
 *
 * Each (rule, focus) pair owns an output set. When input or derived triples
 * change, the affected pairs are marked dirty and re-evaluated in stratum
 * order; their outputs are diffed, reference-counted (two rules may assert the
 * same triple) and written to this engine's derived graph. Net changes of a
 * run are reported to listeners as one delta.
 */
/** A node's value that is an IRI (a scheme), not a blank node's label. */
const IRI_LIKE = /^[A-Za-z][A-Za-z0-9+.-]*:/

/** Whether two readings of a rule are the same rule (reloadRules keeps it, with its outputs). */
function sameRule(a: Rule, b: Rule): boolean {
  return JSON.stringify(a, ruleField) === JSON.stringify(b, ruleField)
}
/**
 * A rule's fields as compared: its query without the prefixes declared before it (a graph that
 * declares one more prefix changes every query's header, not what any of them selects).
 */
const ruleField = (k: string, v: unknown) => (v instanceof Set ? [...v] : k === 'queryParts' && Array.isArray(v) ? [String(v[0]).replace(/^(?:\s*PREFIX\s+[^\n]*\n)*/i, ''), ...v.slice(1)] : v)

/** A triple's terms: a quad's, or a derived triple's Ref. */
type Triple = Pick<Quad, 'subject' | 'predicate' | 'object'>

/**
 * A derived triple in the store: its terms (the store's), how many pairs derive it, and its hash
 * (quadHash). Its graph is the engine's, and no quad is kept for it: one is made when it leaves the
 * store (Engine.quadOf), so a derived triple costs one object of five fields, not two (#679).
 */
class Ref {
  n = 1
  constructor(
    readonly subject: Quad_Subject,
    readonly predicate: Quad_Predicate,
    readonly object: Quad_Object,
    readonly h: number,
  ) {}
}

/** FNV-1a over a string, continuing `h`. */
function mixString(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return Math.imul(h ^ 0x1f, 0x01000193)
}

/**
 * A hash of what quadKey says (subject, predicate, object; not the graph), as a small integer: the
 * engine holds its derived triples by it rather than by their key strings, which cost ~170 bytes a
 * triple (#554). Triples whose hashes meet are told apart by sameTriple.
 */
function quadHash(q: Quad): number {
  let h = 0x811c9dc5
  h = Math.imul(h ^ q.subject.termType.charCodeAt(0), 0x01000193)
  h = mixString(h, q.subject.value)
  h = mixString(h, q.predicate.value)
  const o = q.object
  h = Math.imul(h ^ o.termType.charCodeAt(0), 0x01000193)
  h = mixString(h, o.value)
  if (o.termType === 'Literal') h = mixString(h, o.language || o.datatype.value)
  return (h >>> 0) & 0x3fffffff
}

/** Whether two triples have one quadKey (the graph aside). */
function sameTriple(a: Triple, b: Triple): boolean {
  if (a === b) return true
  const ao = a.object
  const bo = b.object
  if (a.subject.termType !== b.subject.termType || a.subject.value !== b.subject.value || a.predicate.value !== b.predicate.value) return false
  if (ao.termType !== bo.termType || ao.value !== bo.value) return false
  if (ao.termType !== 'Literal') return true
  const bl = bo as typeof ao
  return ao.language ? ao.language === bl.language : !bl.language && ao.datatype.value === bl.datatype.value
}

export class Engine {
  readonly graph: NamedNode
  /** The PROV-O software agent standing for this projection. */
  readonly agent: NamedNode
  readonly stats: EngineStats = { byRule: new Map(), ruleRuns: 0, queries: 0, bulkQueries: 0, fnCalls: 0, derivedAdded: 0, derivedRemoved: 0 }
  private allRules: Rule[]
  private rules: Rule[] = []
  private strata: number[] = []
  private selection: Selection
  private readonly functions: Record<string, FnRule>
  private provenance: boolean
  /** A rule that reads provenance ran (its IRI), while it was not recorded yet: it is, from the end of the run. */
  provenanceWanted?: string
  /** The renderings that read provenance, while it is recorded only on demand. */
  private provenanceReaders?: Set<string>
  /** The components that read provenance (sem:readsProvenance on an instance), while it is recorded only on demand. */
  private provenanceFoci?: Set<string>
  private readonly bulkThreshold: number
  private readonly graphs: Quad_Graph[]
  /** The graphs rules read, and the input graphs among them, by value ('' = the default graph). */
  private readonly graphKeys: ReadonlySet<string>
  private readonly inputGraphKeys: ReadonlySet<string>
  private supers!: (cls: string) => Set<string>
  private ctx: RuleContext

  private rulesByClass = new Map<string, Rule[]>()
  /** class -> those of its rules that read what is minted under their focus (sem:readsMinted). */
  private mintReadersByClass = new Map<string, Rule[]>()
  private followers = new Map<string, Rule[]>()
  /** Path follows (sem:follows a list), by the last predicate of each of their prefixes. */
  private pathFollowers = new Map<string, { rule: Rule; path: string[] }[]>()
  /** Path prefixes whose last step is against a predicate ("^p"): reached from the changed node itself. */
  private inverseFollowers: { rule: Rule; path: string[] }[] = []
  /** SPARQL rules with exact dependencies (exactDependencies), and the removals of the batch being propagated. */
  private exact?: ExactIndex
  private readonly exactOn: boolean
  private removedBatch: Quad[] = []
  /** Rules maintained as views (iv:strategy iv:Incremental), and those whose view was checked against an evaluation. */
  private readonly maintain?: EngineOptions['maintain']
  private maintained = new Map<Rule, MaintainedRule & { stop: () => void }>()
  private checked = new Set<Rule>()
  /**
   * Rules whose view the check found differs from their evaluation: evaluated as usual from then on,
   * never maintained again (activate skips them). A rule read again with another definition is
   * another Rule, so a changed rule is maintained afresh; one that leaves is forgotten (retire).
   */
  private rejected = new Set<Rule>()
  /** The batch's removals by subject, predicate and object (term keys), for lookups. */
  private removedBy = new Map<string, Quad[]>()
  /** Exact dependencies: instances per rule (by (focus, class)), and the rules none of whose foci was evaluated since all were marked. */
  private instancesOf = new Map<Rule, number>()
  /** sem:watchesAnywhere: predicate -> the rules that read it on any node, and each such rule's foci. */
  private anywhere = new Map<string, Rule[]>()
  private anywhereFoci = new Map<Rule, Set<string>>()
  /** sem:watchesStatements: the rules whose focus is a property whose statements they read anywhere. */
  private statementWatchers: Rule[] = []
  /**
   * sem:watchesManyValued: the rules, the predicates each reads (read from the graphs when asked),
   * and each rule's members: the nodes with two values or more of one of those predicates in the
   * input (read when first asked, then kept as changes arrive). Such a rule is member-wise over
   * them: a change costs the nodes it touches, a graph arriving in slices costs each slice its own.
   */
  private manyValuedRules: Rule[] = []
  private manyValuedPredicates?: Map<string, Rule[]>
  private manyValuedMembers = new Map<Rule, Set<string>>()
  private pristine = new Set<Rule>()
  /** Every predicate whose links are indexed: followed alone or on a path. */
  private linkedPredicates = new Set<string>()
  /** focus -> classes that have rules */
  private types = new Map<string, Set<string>>()
  /** focus -> every superclass of its classes (what isInstance asks), until its types change. */
  private targets = new Map<string, Set<string>>()
  /**
   * object -> followed predicate -> subjects, compact (src/small.ts, #554): most objects are linked
   * by one predicate from one subject, which costs a two-element array, not two hash tables.
   */
  private links = new Map<string, SmallMap<SmallSet>>()
  /**
   * How many values a node has along a step (`p`: its objects of p; `^p`: the subjects whose p it
   * is), in this projection's graphs, keyed by node and step: read when first asked, then kept by
   * every change, so a step through a node with many values (a board's two hundred cards) is
   * weighed, and tested for, without reading them all each time (#651). Only counts above zero.
   */
  private stepCounts = new Map<string, number>()
  /** While a delta propagates: its changes the step counts have not heard yet (made when a count is first read meanwhile). */
  private flight?: { delta: Delta; removed: number; added: number; pending?: Map<string, number> }
  /**
   * Each pair's output: its derived triples, as the entries `refs` holds them in (a derived triple
   * costs one entry and one quad however many pairs derive it, and no key string).
   */
  private outputs = new Map<Rule, Map<string, Ref[]>>()
  /** Traced reads of function rules: subject -> rule -> focus -> predicates read ('*' = any). */
  private readers = new Map<string, Map<Rule, Map<string, Set<string>>>>()
  /** The inverse, to retract a pair's previous reads: rule -> focus -> subjects. */
  private readsOf = new Map<Rule, Map<string, string[]>>()
  /**
   * Function-rule pairs whose last evaluation read only what its trace records (RuleContext.opaque):
   * their traced reads re-run them, so what they follow (sem:follows) does not.
   */
  private traced = new Map<Rule, Set<string>>()
  /** Pairs that follow queries, by rule and focus, and by the predicates they read ('*' = any). */
  private queryFollowers = new Map<Rule, Map<string, Follower>>()
  private queryFollowersByPredicate = new Map<string, Set<Follower>>()
  /** Followers whose reads changed, waiting for the next frame (sem:refresh sem:NextFrame). */
  private stale = new Set<Follower>()
  /**
   * Called when work starts waiting for the next frame (once until refresh()): the host
   * schedules refresh() then.
   */
  onStale?: () => void
  /** The derived triples by quadHash (several, where their hashes meet), and how many there are. */
  private refs = new Map<number, Ref | Ref[]>()
  private refCount = 0
  private dirty = new Map<number, Map<Rule, Set<string>>>()
  /** Member-wise rules: rule -> focus -> member keys with output (to retract them). */
  private memberKeys = new Map<Rule, Map<string, Set<string>>>()
  /**
   * Member-wise SPARQL rules read their member's triples ($member) untraced, so a change to
   * a member re-runs its pairs: member -> rule -> pair keys (function rules trace their reads).
   */
  private memberReaders = new Map<string, Map<Rule, Set<string>>>()
  private current = -Infinity
  /** Whether the triple being propagated types a minted (derived) instance. */
  private derivedTrigger = false
  /** The (rule, focus) whose output is being committed: its own writes never re-dirty it. */
  private committing?: { rule: Rule; focus: string }
  /**
   * typedInInput's answers until the end of the run (or of stopHeld's retractions): rules write
   * only the derived graph, so the input graphs do not change meanwhile (a new input change
   * clears it, in process).
   */
  private typedIn = new Map<string, boolean>()
  /** Evaluations per (rule, focus) in the current run, to catch rules that never settle. */
  private evaluations = new Map<Rule, Map<string, number>>()
  private pending = { add: new Map<string, Quad>(), remove: new Map<string, Quad>() }
  private listeners: Listener[] = []
  /**
   * Demand-driven evaluation: when set, (rule, focus) pairs whose focus is not
   * demanded (e.g. not shown) are parked instead of evaluated, until resume().
   */
  demand?: (focus: string) => boolean
  /**
   * Whether a pair must wait for data not in memory (a whole reader of a fragmented collection whose
   * fragments are out, src/retention/fragments.ts): it keeps what it derived and is evaluated once wake()
   * is called. Asked of each pair evaluated; absent, nothing waits.
   */
  waits?: (rule: Rule, focus: string) => boolean
  /** Pairs waiting (waits), by rule. */
  private waiting = new Map<Rule, Set<string>>()

  /** Pairs that waited are due: evaluated in the next run (the data they wait for came in). */
  wake(): void {
    for (const [rule, foci] of this.waiting) for (const focus of foci) this.markDirty(rule, focus)
    this.waiting.clear()
  }

  /** The foci a rule has derived something for. */
  foci(rule: Rule): Iterable<string> {
    return this.outputs.get(rule)?.keys() ?? []
  }
  /** Whether parked work for a focus may be evaluated in idle time (see sem:warm). */
  warmable?: (focus: string) => boolean
  private deferred = new Parked<Rule>(focusOf)
  /**
   * Focuses with parked work whose types changed since they were parked (or parked without
   * checking): only their pairs can have stopped being instances (see resume()).
   */
  private retyped = new Set<string>()
  /** Whether every parked focus must be checked (the instance index was rebuilt). */
  private retypedAll = false
  /** While warming, parked work is evaluated regardless of demand (until the step's budget, see warmsNow). */
  private warming = false
  /** When the current warming step's budget ends (performance.now()). */
  private warmUntil = Infinity
  /**
   * The foci the current warming step has evaluated a pair of (the ones it picked among them), and
   * (prefixed with MINTER) the foci that minted them: each is finished whatever the budget, with
   * what it mints and what was minted beside it, so no component is left half evaluated and no
   * minted parts half placed (a tree's items: each one's own rendering says where it goes among the
   * others, and the item over them lists them all).
   */
  private started = new Set<string>()

  private startWarming(focus: string) {
    if (this.started.has(focus)) return
    this.started.add(focus)
    const minter = owningFocus(focus)
    if (minter !== focus) this.started.add(MINTER + minter)
  }

  /**
   * Whether an undemanded pair is evaluated now rather than parked: while warming, within the
   * step's budget, or of a focus the step started, minted under one or beside one. Over the budget,
   * what the step makes due for other components parks as it would outside warming (as a lazy part
   * is, whole), and a later step picks it up (#421): a step costs about its budget, not the whole
   * cascade of what it picked, and what it leaves is what lazy parking leaves - components (with
   * their minted parts) evaluated or not at all.
   */
  private warmsNow(key: string): boolean {
    if (!this.warming) return false
    if (performance.now() < this.warmUntil) return true
    for (let at = focusOf(key); ; ) {
      if (this.started.has(at)) return true
      const up = owningFocus(at)
      if (up === at) return false
      if (this.started.has(MINTER + up)) return true
      at = up
    }
  }
  /**
   * The turn's time budget (src/engine/watchdog.ts): over it, the rest of a run's pending pairs
   * are held instead of evaluated, until the runtime continues or stops them.
   */
  watchdog?: Watchdog
  /**
   * How many derived triples this engine may hold (Infinity by default; an authored projection's
   * policy sets it, safe:maxDerived). Over it, a watched run stops at its next check, as over the
   * turn's budget.
   */
  maxDerived = Infinity
  /**
   * The rules of the trusted store an authored projection's policy was read from
   * (SafetyPolicy.trustedRules): an evaluation of one this store defines the same is the
   * framework's work, not counted against the turn's evaluation budget (Watchdog.maxEvaluations),
   * which bounds the authored graph's own rules. Absent: every evaluation counts.
   */
  trustedRules?: ReadonlyMap<string, string>
  /** Whether a rule's evaluations count against the evaluation budget (by rule, as trustedRules says). */
  private counted = new WeakMap<Rule, boolean>()
  private counts(rule: Rule): boolean {
    if (!this.trustedRules) return true
    let c = this.counted.get(rule)
    if (c === undefined) this.counted.set(rule, (c = this.trustedRules.get(rule.iri) !== ruleDefinition(this.store, rule.iri)))
    return c
  }
  /** Whether the output is over maxDerived (blamed on the turn when it binds). */
  private overOutput(wd: Watchdog): boolean {
    return this.stats.derivedAdded - this.stats.derivedRemoved > this.maxDerived && wd.bounded && wd.over('output')
  }
  private retired?: Retired
  private readonly retiredReported = new Set<string>()
  /** Pairs set aside by a suspended run, by stratum: still to evaluate. */
  private held = new Map<number, Map<Rule, Set<string>>>()
  private heldPairs = 0
  /** Pairs a stopped stall left out of date: their output is as it was before the stall. */
  private stopped = new Map<Rule, Set<string>>()
  private stoppedPairs = 0
  /**
   * Input-only (rule, key) pairs that hold state (output, reads and their tracing, followed queries,
   * member registrations, dirty, held or stopped work: ownsPairState), by owning focus and by rule: the owner's last
   * input type going retires exactly these (retireInputPairs), and a rule leaving drops its own
   * (retire), without a search of the rest. Parked pairs are indexed by owner in `deferred`.
   */
  private inputPairs = new Map<string, Map<Rule, Set<string>>>()
  private inputPairsByRule = new Map<Rule, Set<string>>()
  private inputPairCount = 0

  constructor(
    readonly store: GraphStore,
    opts: EngineOptions,
  ) {
    const f = store.factory
    this.graph = f.namedNode('urn:semblance:derived:' + (opts.name ?? 'main'))
    this.agent = f.namedNode('urn:semblance:projection:' + (opts.name ?? 'main'))
    this.graphs = [f.defaultGraph(), ...(opts.inputGraphs ?? []).map((g) => f.namedNode(g)), this.graph]
    this.graphKeys = new Set(this.graphs.map((g) => g.value))
    this.inputGraphKeys = new Set(this.graphs.slice(0, -1).map((g) => g.value))
    this.functions = opts.functions ?? {}
    this.provenance = opts.provenance === true
    this.bulkThreshold = opts.bulkThreshold ?? 2
    this.exactOn = opts.exactDependencies ?? (typeof process !== 'undefined' && process.env?.SEMBLANCE_EXACT_DEPS === '1')
    this.maintain = opts.maintain
    this.allRules = this.readRules(opts.provenance === 'onDemand')
    this.selection = { modality: opts.modality, layers: new Set(opts.layers ?? []), prefer: opts.prefer ?? 'sparql', sparql: store.sparql, extensions: store.extensions, languages: opts.languages ?? [] }
    this.ctx = createContext(store, this.graphs, opts.modality, this.selection.languages)
    this.activate(selectRules(this.allRules, this.selection, warn))
  }

  /**
   * Read the rules, the class hierarchy and what the rules declare about themselves (where we
   * are, provenance) from the store: at construction, and again when a delta adds or removes
   * rules (reloadRules).
   */
  private readRules(onDemand: boolean): Rule[] {
    const f = this.store.factory
    this.supers = superclasses(this.store)
    const all = loadRules(this.store)
    this.locationReaders = new Map(
      this.store
        .match(null, f.namedNode(NS.sem + 'readsLocation'), null)
        .filter((q) => q.object.value === 'true' || q.object.value === NS.nav + 'TopDimensions')
        .map((q) => [q.subject.value, q.object.value === 'true' ? 'all' : 'top'] as const),
    )
    if (onDemand) {
      // A rendering reads provenance when any of its implementations' queries names PROV-O.
      // Only what the engine writes (provenanceOf); prov:wasDerivedFrom and the like are the app's own data.
      const written = /(?:\bprov:|ns\/prov#)(?:wasGeneratedBy|wasInfluencedBy|wasAssociatedWith|qualifiedAssociation|hadPlan|used|Activity|SoftwareAgent|Association)\b/
      const reads = (r: Rule) => written.test((r.queryParts?.join('$this') ?? '').split('\n').filter((l) => !/^\s*PREFIX\s/i.test(l)).join('\n'))
      this.provenanceReaders = new Set(all.filter(reads).map((r) => r.slot))
      // And the renderings that say so (sem:readsProvenance: function-only ones, those running queries the graph holds).
      // A component can say so too (one that runs queries the graph holds about provenance: an
      // inspector): from when it is shown.
      this.provenanceFoci = new Set()
      for (const q of this.store.match(null, f.namedNode(NS.sem + 'readsProvenance'), null)) {
        if (q.object.value !== 'true') continue
        if (this.store.match(q.subject, f.namedNode(RDF_TYPE), f.namedNode(NS.sem + 'Rendering')).length) this.provenanceReaders.add(q.subject.value)
        else this.provenanceFoci.add(q.subject.value)
      }
    }
    return all
  }

  get languages(): readonly string[] {
    return this.selection.languages ?? []
  }

  get activeRules(): readonly Rule[] {
    return this.rules
  }

  /** Active rules that currently produce output for at least one focus. */
  rulesInUse(): Rule[] {
    return this.rules.filter((r) => (this.outputs.get(r)?.size ?? 0) > 0)
  }

  /** The modality this engine projects into (mod:Screen, mod:Text). */
  get modality(): string {
    return this.selection.modality
  }

  /** Number of distinct derived triples currently asserted. */
  get derivedSize(): number {
    return this.refCount
  }

  /**
   * Sizes of the engine's bookkeeping, for leak checks: all must stay bounded by what is derived. For
   * the larger structures (`…Bytes`), an estimate of the bytes their containers take (src/small.ts):
   * it walks them.
   */
  footprint(): Record<string, number> {
    return { ...this.entries(), ...this.bytes() }
  }

  private bytes(): Record<string, number> {
    // A derived triple: its entry in refs and its Ref (the terms are the store's).
    let refsBytes = small.mapBytes(this.refs.size) + this.refCount * small.objectBytes(5)
    for (const e of this.refs.values()) if (Array.isArray(e)) refsBytes += small.arrayBytes(e.length)
    let outputsBytes = small.mapBytes(this.outputs.size)
    for (const byFocus of this.outputs.values()) {
      outputsBytes += small.mapBytes(byFocus.size)
      for (const refs of byFocus.values()) outputsBytes += small.arrayBytes(refs.length)
    }
    let linksBytes = small.mapBytes(this.links.size)
    for (const byPred of this.links.values()) {
      linksBytes += small.mapOfBytes(byPred)
      for (let i = 1; i < (byPred?.length ?? 0); i += 2) linksBytes += small.setOfBytes(byPred![i] as SmallSet)
    }
    let readersBytes = small.mapBytes(this.readers.size)
    for (const byRule of this.readers.values()) {
      readersBytes += small.mapBytes(byRule.size)
      for (const foci of byRule.values()) {
        readersBytes += small.mapBytes(foci.size)
        for (const preds of foci.values()) readersBytes += small.setBytes(preds.size)
      }
    }
    let typesBytes = small.mapBytes(this.types.size) + small.mapBytes(this.targets.size)
    for (const classes of this.types.values()) typesBytes += small.setBytes(classes.size)
    for (const classes of this.targets.values()) typesBytes += small.setBytes(classes.size)
    const stepCountsBytes = small.mapBytes(this.stepCounts.size)
    return { refsBytes, outputsBytes, linksBytes, readersBytes, typesBytes, stepCountsBytes, deferredBytes: this.deferred.bytes() }
  }

  private entries(): Record<string, number> {
    let outputs = 0
    for (const byFocus of this.outputs.values()) outputs += byFocus.size
    let readers = 0
    for (const byRule of this.readers.values()) for (const foci of byRule.values()) readers += foci.size
    let readsOf = 0
    for (const byFocus of this.readsOf.values()) readsOf += byFocus.size
    const deferred = this.deferred.size
    let members = 0
    for (const byOwner of this.memberKeys.values()) for (const keys of byOwner.values()) members += keys.size
    let following = 0
    for (const byFocus of this.queryFollowers.values()) following += byFocus.size
    let memberReaders = 0
    for (const byRule of this.memberReaders.values()) for (const keys of byRule.values()) memberReaders += keys.size
    let keepers = 0
    for (const byRule of this.keepers.values()) for (const foci of byRule.values()) keepers += foci.size
    return { refs: this.refCount, outputs, readerSubjects: this.readers.size, readers, readsOf, deferred, members, memberReaders, keepers, types: this.types.size, links: this.links.size, stepCounts: this.stepCounts.size, following, stale: this.stale.size, inputPairOwners: this.inputPairs.size, inputPairRules: this.inputPairsByRule.size, inputPairs: this.inputPairCount, names: this.ctx.footprint?.().names ?? 0, exactDeps: ruleDepsCached(this.store.factory) }
  }

  onChange(listener: Listener): () => void {
    this.listeners.push(listener)
    return () => (this.listeners = this.listeners.filter((l) => l !== listener))
  }

  private evaluationListeners: ((slot: string, focus: string) => void)[] = []
  /** Hear every (rule, focus) evaluation: the rendering it implements (its slot) and the focus. For tracing what a change re-ran. */
  onEvaluate(listener: (slot: string, focus: string) => void): () => void {
    this.evaluationListeners.push(listener)
    return () => (this.evaluationListeners = this.evaluationListeners.filter((l) => l !== listener))
  }

  /** Initial projection of everything already in the store. */
  start(): void {
    this.stateViewer()
    this.reindex()
    for (const [focus, classes] of this.types) for (const cls of classes) for (const r of this.rulesFor(cls)) this.markFocus(r, focus)
    // Every focus of every rule is dirty: until a rule runs, no change can make it dirtier.
    if (this.exact) this.pristine = new Set(this.rules)
    this.run()
  }

  /** Propagate a change that has already been applied to the store's default graph. */
  process(delta: Delta): void {
    this.typedIn.clear()
    // The store holds the whole delta already: a step count first read while it propagates leaves out what it has not heard.
    const flight = (this.flight = { delta, removed: 0, added: 0 })
    try {
      for (const q of delta.remove) flight.removed++, this.propagate(q, -1)
      for (const q of delta.add) flight.added++, this.propagate(q, 1)
    } finally {
      this.flight = undefined
    }
    this.retireInputPairs(delta)
    this.noteManyValued(delta)
    // Where we are changed: what reads it is due, also when the same change defines rules (their
    // reload keeps the dirt of the rules that stay, and runs).
    this.locationChanged(delta)
    // A graph loaded (or unloaded) after start that defines rules: they join (or leave) the running engine.
    if (this.definesRules(delta)) return this.reloadRules()
    this.run()
  }

  /**
   * An input type removed: the input-only pairs of that owner that are no longer its (the owner is
   * no longer typed in the input, or no longer an instance of the rule's target) retire. Parked
   * pairs are dropped; pairs with state are dirtied, and evaluateAll withdraws what they hold
   * without evaluating an owner absent from the input. markFocus alone cannot reach them all: a
   * member pair with no output whose link went in the same change is named by nothing in the store.
   * It costs the changed owners' pairs.
   */
  private retireInputPairs(delta: Delta) {
    let owners: Set<string> | undefined
    for (const q of delta.remove) if (q.predicate.value === RDF_TYPE && q.subject.termType === 'NamedNode' && this.inputGraphKeys.has(q.graph.value)) (owners ??= new Set()).add(q.subject.value)
    if (!owners) return
    const retired = (rule: Rule, key: string) => rule.inputOnly && (!this.typedInInput(focusOf(key)) || !this.isInstance(key, rule))
    for (const owner of owners) {
      if (this.deferred.hasFocus(owner)) this.deferred.take(owner, retired)
      const byRule = this.inputPairs.get(owner)
      if (!byRule) continue
      const due: [Rule, string][] = []
      for (const [rule, keys] of byRule) for (const key of keys) if (retired(rule, key)) due.push([rule, key])
      for (const [rule, key] of due) this.markDirty(rule, key)
    }
  }

  /**
   * Whether a change adds or removes rules or what they read about themselves: a sem:Rule or
   * sem:Rendering typed, a triple about a rule or the rendering it implements, a subclass link
   * (which classes a rule applies to), a sem:readsLocation or sem:readsProvenance.
   */
  private definesRules(delta: Delta): boolean {
    if (!delta.add.length && !delta.remove.length) return false
    let defined = this.ruleSubjects
    if (!defined) {
      defined = new Set()
      for (const r of this.allRules) defined.add(r.iri), defined.add(r.slot)
      this.ruleSubjects = defined
    }
    const RULE = SEM.Rule
    const RENDERING = NS.sem + 'Rendering'
    const LOCATION = NS.sem + 'readsLocation'
    const PROVENANCE = NS.sem + 'readsProvenance'
    const test = (q: Quad) => {
      const p = q.predicate.value
      if (p === RDF_TYPE) return q.object.value === RULE || q.object.value === RENDERING || (defined.has(q.subject.value) && q.graph.termType === 'DefaultGraph')
      return p === RDFS_SUBCLASS || p === LOCATION || p === PROVENANCE || (defined.has(q.subject.value) && q.graph.termType === 'DefaultGraph')
    }
    return delta.add.some(test) || delta.remove.some(test)
  }

  /** The IRIs of every rule and of the renderings they implement (definesRules), until the rules are read again. */
  private ruleSubjects?: Set<string>

  /**
   * Read the rules again (a graph that defines rules was loaded into the store, or unloaded) and
   * make the running engine what one started with them would be, as enabling a layer does
   * (reconfigure): a rule whose definition is unchanged keeps its outputs and its place; a new one
   * (or a changed one) is evaluated for every focus it applies to, in its stratum; a removed one
   * withdraws its output. The work costs what the rules added or removed, not the app.
   */
  private reloadRules(): void {
    const before = new Map(this.allRules.map((r) => [r.iri, r]))
    const supersBefore = this.supers
    const read = this.readRules(this.provenanceReaders !== undefined)
    // The same rule (by IRI and definition) stays the same object: its outputs and bookkeeping are keyed by it.
    this.allRules = read.map((r) => {
      const old = before.get(r.iri)
      if (!old || !sameRule(old, r)) return r
      // The same rule, with the prefixes known now.
      old.queryParts = r.queryParts
      return old
    })
    this.ruleSubjects = undefined
    this.locationValues = undefined
    // What function rules memoize about the ontology (ctx.memo: the declared prefixes, a class's
    // properties) is read afresh, as an engine started with these rules would.
    this.ctx = createContext(this.store, this.graphs, this.selection.modality, this.selection.languages)
    this.reconfigure({}, supersBefore)
  }

  /** The renderings that read where we are (sem:readsLocation), by slot: every dimension, or the top-level ones. */
  private locationReaders!: Map<string, 'all' | 'top'>
  /** "subject property" of each nav:Dimension's value: the dimensions it is the value of, and whether one is top-level (no nav:parent). */
  private locationValues?: Map<string, { dims: string[]; top: boolean }>

  /**
   * A dimension's value changed (the page, the language): every rendering that reads where we are
   * (sem:readsLocation: link destinations, which keep the language) is due again for each focus it
   * has output for. Such a value is a property of a node the focus need not reach.
   */
  private locationChanged(delta: Delta) {
    if (!this.locationReaders.size) return
    if (delta.add.some((q) => q.predicate.value.startsWith(NS.nav)) || delta.remove.some((q) => q.predicate.value.startsWith(NS.nav))) this.locationValues = undefined
    const f = this.store.factory
    if (!this.locationValues) {
      this.locationValues = new Map()
      for (const q of this.store.match(null, f.namedNode(NS.nav + 'subject'), null, f.defaultGraph())) {
        const p = this.store.match(q.subject, f.namedNode(NS.nav + 'property'), null, f.defaultGraph())[0]?.object.value
        if (!p) continue
        const top = this.store.match(q.subject, f.namedNode(NS.nav + 'parent'), null, f.defaultGraph()).length === 0
        const key = q.object.value + ' ' + p
        const entry = this.locationValues.get(key) ?? { dims: [], top: false }
        entry.dims.push(q.subject.value)
        entry.top ||= top
        this.locationValues.set(key, entry)
      }
    }
    const values = this.locationValues
    const changed = new Set<string>()
    for (const q of [...delta.add, ...delta.remove]) for (const d of values.get(q.subject.value + ' ' + q.predicate.value)?.dims ?? []) changed.add(d)
    if (!changed.size) return
    for (const rule of this.rules) {
      // nav:TopDimensions: only the foci whose output says they keep a dimension that changed (nav:keeps), by the index.
      if (this.locationReaders.get(rule.slot) !== 'all') continue
      for (const focus of this.outputs.get(rule)?.keys() ?? []) this.markDirty(rule, focus)
    }
    for (const dim of changed) {
      for (const [rule, foci] of this.keepers.get(dim) ?? []) {
        if (this.locationReaders.get(rule.slot) !== 'top') continue
        for (const focus of foci) this.markDirty(rule, focus)
      }
    }
  }

  /**
   * The pairs whose output says they keep a dimension (nav:keeps): dimension -> rule -> foci. A
   * navigation dirties the pairs that keep what changed, whatever the number of links (Docs and
   * Reference hold thousands). Kept by commit, for every rule (what reads only the top-level
   * dimensions is decided when a dimension changes, so a reload of the rules needs no rebuild).
   */
  private keepers = new Map<string, Map<Rule, Set<string>>>()

  /** Index the dimensions a pair's output keeps, from its last output (`prev`) to its next. */
  private indexKeepers(rule: Rule, focus: string, prev: readonly Ref[] | undefined, next: readonly Ref[]) {
    const keeps = NS.nav + 'keeps'
    let before: Set<string> | undefined
    let after: Set<string> | undefined
    if (prev) for (const r of prev) if (r.predicate.value === keeps) (before ??= new Set()).add(r.object.value)
    for (const r of next) if (r.predicate.value === keeps) (after ??= new Set()).add(r.object.value)
    if (before) {
      for (const dim of before) {
        if (after?.has(dim)) continue
        const byRule = this.keepers.get(dim)
        const foci = byRule?.get(rule)
        if (!foci) continue
        foci.delete(focus)
        if (!foci.size) byRule!.delete(rule)
        if (!byRule!.size) this.keepers.delete(dim)
      }
    }
    if (after) {
      for (const dim of after) {
        let byRule = this.keepers.get(dim)
        if (!byRule) this.keepers.set(dim, (byRule = new Map()))
        let foci = byRule.get(rule)
        if (!foci) byRule.set(rule, (foci = new Set()))
        foci.add(focus)
      }
    }
  }

  /**
   * When each focus with output was last seen shown (by evict's scans), prepared ahead (warm) or
   * shown with parked work (resume), on one clock: evict releases the oldest first.
   */
  private shownAt = new Map<string, number>()
  private scans = 0

  /**
   * Drop the output of hidden work (docs/RETENTION.md): derived state, rebuilt when it is shown again.
   * Pairs whose focus is not demanded, not always evaluated and not kept (`keep`: sem:warm sem:Eager)
   * lose their output and are parked again, as if never shown, a focus at a time: those seen shown or
   * prepared longest ago first (never seen: first of all), until about `limit` derived triples are
   * released. Returns how many were. Costs a look at every pair with output: for idle time, under
   * memory pressure or past a derived budget (ret:keepDerived).
   */
  evict(limit = Infinity, keep?: (focus: string) => boolean): number {
    if (!this.demand || limit <= 0) return 0
    const scan = ++this.scans
    const shown = new Map<string, boolean>()
    const isShown = (owner: string) => {
      let v = shown.get(owner)
      if (v === undefined) shown.set(owner, (v = this.demand!(owner) || !!keep?.(owner)))
      return v
    }
    const hidden: { rule: Rule; key: string; owner: string }[] = []
    for (const [rule, byFocus] of this.outputs) {
      if (rule.always) continue
      for (const key of byFocus.keys()) {
        const owner = focusOf(key)
        if (isShown(owner)) this.shownAt.set(owner, scan)
        else hidden.push({ rule, key, owner })
      }
    }
    // What has no output any more needs no stamp (the map stays as large as what has output).
    for (const owner of this.shownAt.keys()) if (!shown.has(owner)) this.shownAt.delete(owner)
    if (!hidden.length) return 0
    const at = (owner: string) => this.shownAt.get(owner) ?? 0
    hidden.sort((a, b) => at(a.owner) - at(b.owner) || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0))
    const before = this.refCount
    for (let i = 0; i < hidden.length && before - this.refCount < limit; ) {
      const owner = hidden[i]!.owner
      for (; i < hidden.length && hidden[i]!.owner === owner; i++) {
        const { rule, key } = hidden[i]!
        if (!this.outputs.get(rule)?.has(key)) continue
        this.commit(rule, key, [])
        this.forgetReads(rule, key)
        this.forgetFollowing(rule, key)
        if (this.isInstance(key, rule)) this.deferred.add(rule, key)
      }
      this.shownAt.delete(owner)
    }
    // What read the released output follows (parked, being hidden too, or run if shown).
    this.run()
    return before - this.refCount
  }

  /** Whether any undemanded work is parked. */
  get hasDeferred(): boolean {
    return this.deferred.size > 0
  }

  /**
   * Evaluate parked work regardless of demand, in small slices, for at most
   * `budgetMs` (e.g. in idle time): hidden views become ready before they are
   * shown, and interactions never pay for them. Returns whether work remains.
   */
  warm(budgetMs: number, slice = 4, only?: (focus: string) => boolean): boolean {
    if (!this.demand) return false
    const until = performance.now() + budgetMs
    while (this.next < this.due.length && performance.now() < until) {
      const [rule, foci] = this.due[this.next++]!
      // (Hidden since: it is parked as it is evaluated.)
      for (const focus of foci) this.markDirty(rule, focus)
      this.run()
    }
    if (this.next < this.due.length) return true
    this.due = []
    this.next = 0
    const test = only ?? this.warmable
    // Asked once per focus (many parked pairs share one), afresh after each run, which may move it.
    const known = new Map<string, boolean>()
    const allowed =
      test &&
      ((focus: string) => {
        let v = known.get(focus)
        if (v === undefined) known.set(focus, (v = test(focus)))
        return v
      })
    this.warming = true
    this.warmUntil = until
    // What is prepared now counts as seen now, for eviction (not after what is shown at the next scan).
    const stamp = ++this.scans
    try {
      // Mostly nothing parked may be warmed (lazy parts): that costs a look per focus, not per pair.
      while (performance.now() < until && this.hasWarmable(allowed)) {
        let picked = 0
        this.started.clear()
        for (const [, foci] of this.deferred) {
          for (const focus of foci) {
            const owner = focusOf(focus)
            // Lazy parts stay parked until they are shown (or intended: `only`).
            if (allowed && !allowed(owner)) continue
            // A focus is picked whole (every pair parked for it), with the parked foci minted beside
            // it, so a step that stops at its budget leaves them evaluated, not half.
            const minter = owningFocus(owner)
            const foci = [owner]
            if (minter !== owner) for (const other of this.deferred.foci()) if (other !== owner && owningFocus(other) === minter && (!allowed || allowed(other))) foci.push(other)
            const pairs = foci.flatMap((x) => this.deferred.take(x))
            pairs.sort((a, b) => a[2] - b[2] || a[3] - b[3])
            for (const [r, key] of pairs) this.markDirty(r, key)
            for (const x of foci) this.startWarming(x), this.shownAt.set(x, stamp)
            if ((picked += pairs.length) >= slice) break
          }
          if (picked >= slice) break
        }
        this.run()
        known.clear()
      }
    } finally {
      this.warming = false
      this.warmUntil = Infinity
      this.started.clear()
    }
    return this.hasWarmable(allowed)
  }

  /**
   * The graphs that arrive after start have all arrived (the rest of a page's graphs, #209): what
   * was evaluated before them read a store that has grown since, and not all it read is what it
   * declares (a class's slug, a phrase's name in a query). Every pair is due
   * again, as if started now: what is hidden parked until it is shown, what is shown or always
   * evaluated in warm(), a few foci of a rule at a time and in stratum order, so no long task. What
   * did not change costs its evaluation and no patch. It happens once per arrival, not per change.
   */
  reread(): void {
    // (What says what it reads over the graph, sem:watchesManyValued, has heard all of it, member by member.)
    for (const [focus, classes] of this.types) for (const c of classes) for (const r of this.rulesFor(c)) if (!r.manyValued.length) this.markFocus(r, focus)
    if (!this.demand) return this.run()
    const due: [Rule, string[]][] = []
    for (const stratum of [...this.dirty.keys()].sort((a, b) => a - b)) {
      for (const [rule, foci] of this.dirty.get(stratum)!) {
        const shown: string[] = []
        for (const focus of foci) {
          if (rule.always || this.demand(focusOf(focus))) shown.push(focus)
          else this.deferred.add(rule, focus)
        }
        for (let i = 0; i < shown.length; i += REREAD_SLICE) due.push([rule, shown.slice(i, i + REREAD_SLICE)])
      }
    }
    const moved = [...this.dirty.values()]
    this.dirty.clear()
    // Due or parked now, no longer dirty: an input-only pair stays indexed only for what else it holds.
    for (const byRule of moved) for (const [rule, foci] of byRule) if (rule.inputOnly) for (const focus of foci) this.syncInputPair(rule, focus)
    this.due = due
    this.next = 0
  }

  /** What reread() found due and warm() has not evaluated yet (from `next` on). */
  private due: [Rule, string[]][] = []
  private next = 0

  /** Whether parked work remains that idle time may evaluate. */
  private hasWarmable(allowed = this.warmable): boolean {
    if (!allowed) return this.deferred.size > 0
    for (const focus of this.deferred.foci()) if (allowed(focus)) return true
    return false
  }

  /** Evaluate parked pairs whose focus is now demanded. Returns whether anything ran. */
  resume(): boolean {
    if (!this.demand) return false
    // A pair resumes when its focus is demanded or it is no longer an instance. Demand is
    // asked once per focus; only focuses whose types changed since they were parked can hold
    // pairs that stopped being instances. Pairs resume in the order they were parked.
    const resumed: [Rule, string, number, number][] = []
    const check = this.retypedAll ? undefined : this.retyped
    let stamp = 0
    for (const owner of this.deferred.foci()) {
      if (this.demand(owner)) resumed.push(...this.deferred.take(owner)), this.shownAt.set(owner, (stamp ||= ++this.scans))
      else if (!check || check.has(owner)) resumed.push(...this.deferred.take(owner, (rule, key) => !this.isInstance(key, rule)))
    }
    this.retyped.clear()
    this.retypedAll = false
    if (!resumed.length) return false
    resumed.sort((a, b) => a[2] - b[2] || a[3] - b[3])
    for (const [rule, focus] of resumed) this.markDirty(rule, focus)
    this.run()
    return true
  }

  /** Whether followed queries' reads changed since the last refresh() (see sem:refresh). */
  get hasStale(): boolean {
    return this.stale.size > 0
  }

  /**
   * Re-run, once each, the rules whose followed queries read triples that changed since the
   * last refresh (sem:refresh sem:NextFrame): the host calls this at its next frame, so a burst
   * of changes costs one evaluation. Returns whether anything was re-run.
   */
  refresh(): boolean {
    if (!this.stale.size) return false
    const stale = [...this.stale]
    this.stale.clear()
    for (const f of stale) this.markDirty(f.rule, f.focus)
    this.run()
    return true
  }

  /**
   * Switch modality, layers or implementation preference. Rules that are no
   * longer selected retract their output; every selected rule is re-evaluated
   * (kept rules may read what the retracted ones produced) and diffing keeps
   * the resulting delta minimal. `supersBefore` is the class hierarchy before the rules were read
   * again: a kept rule also runs for what a new subclass link made its instance (or unmade), which
   * no triple about the focus says (a graph that defines a class arriving after its instances, #350).
   */
  reconfigure(sel: Partial<Selection>, supersBefore?: (cls: string) => Set<string>): void {
    // A language change alone re-runs only what picked a text by language (util.text
    // records it as a read of LANGUAGE); everything else stays as it is.
    if (sel.languages && sel.modality === undefined && sel.prefer === undefined && sel.layers === undefined) {
      this.selection = { ...this.selection, languages: sel.languages }
      this.ctx = createContext(this.store, this.graphs, this.selection.modality, this.selection.languages)
      this.stateViewer()
      for (const [rule, foci] of this.readers.get(LANGUAGE) ?? []) for (const focus of foci.keys()) this.markDirty(rule, focus)
      this.markLanguageReaders()
      this.run()
      return
    }
    this.selection = { ...this.selection, ...sel }
    if (sel.modality || sel.languages) this.ctx = createContext(this.store, this.graphs, this.selection.modality, this.selection.languages)
    if (sel.languages) this.stateViewer(), this.markLanguageReaders()
    const after = selectRules(this.allRules, this.selection, warn)
    // Swapping modality or implementations can change every output:
    // re-evaluate all. Otherwise (layers) only added rules run; rules reading what
    // changed are re-run by ordinary propagation (traced reads, sem:readsMinted).
    const full = sel.modality !== undefined || sel.prefer !== undefined
    const before = new Set(this.rules)
    const kept = new Set(full ? [] : after.filter((r) => before.has(r)))
    // A rule on its way out is not probed while its output is withdrawn (nor is one about to run for every focus).
    if (this.exact) for (const r of [...this.rules, ...after]) if (!kept.has(r)) this.pristine.add(r)
    this.dropRules(kept)
    this.activate(after)
    this.reindex()
    for (const [focus, classes] of this.types) for (const c of classes) for (const r of this.rulesFor(c)) if (!kept.has(r) || (supersBefore && !supersBefore(c).has(r.target))) this.markFocus(r, focus)
    if (supersBefore) for (const r of kept) for (const key of this.outputs.get(r)?.keys() ?? []) if (!this.isInstance(key, r)) this.markDirty(r, key)
    if (this.exact) for (const r of after) if (!kept.has(r)) this.pristine.add(r)
    this.run()
  }

  /**
   * A rule leaves the running engine, its output withdrawn: nothing it left may run it again. Work
   * parked, held or stopped for it and what it read would evaluate it for a focus later, next to the
   * rule that took its slot (a function rule on a page whose first graphs lacked its SPARQL twin, #332).
   */
  private retire(rule: Rule) {
    // An input-only rule's pairs with state are indexed: their member registrations go by that index.
    const keys = rule.inputOnly ? [...(this.inputPairsByRule.get(rule) ?? [])] : []
    this.outputs.delete(rule)
    for (const [dim, byRule] of this.keepers) if (byRule.delete(rule) && !byRule.size) this.keepers.delete(dim)
    this.memberKeys.delete(rule)
    this.forgetAllFollowing(rule)
    this.deferred.dropRule(rule)
    this.due = this.due.filter(([r], i) => r !== rule || i < this.next)
    // What the retractions dirtied for it (rules that stay keep theirs).
    for (const byRule of this.dirty.values()) byRule.delete(rule)
    for (const byRule of this.held.values()) {
      this.heldPairs -= byRule.get(rule)?.size ?? 0
      byRule.delete(rule)
    }
    this.stoppedPairs -= this.stopped.get(rule)?.size ?? 0
    this.stopped.delete(rule)
    for (const focus of [...(this.readsOf.get(rule)?.keys() ?? [])]) this.forgetReads(rule, focus)
    this.readsOf.delete(rule)
    this.traced.delete(rule)
    this.pristine.delete(rule)
    this.checked.delete(rule)
    this.rejected.delete(rule)
    this.evaluations.delete(rule)
    for (const key of keys) {
      if (rule.forEach && rule.kind === 'sparql' && memberOf(key) !== undefined) this.trackMember(rule, key, false)
      this.syncInputPair(rule, key)
    }
    if (!this.heldPairs) this.watchdog?.released(this)
  }

  /**
   * The rules not kept leave: their output withdrawn, then each retired. It costs what they held:
   * only a member-wise SPARQL rule that is not input-only (whose member registrations are not
   * indexed by rule) has the registrations of every member searched for its own.
   */
  private dropRules(kept: ReadonlySet<Rule>) {
    const going = this.rules.filter((r) => !kept.has(r))
    for (const r of going) for (const focus of [...(this.outputs.get(r)?.keys() ?? [])]) this.commit(r, focus, [])
    for (const r of going) this.retire(r)
    const unindexed = new Set(going.filter((r) => !r.inputOnly && r.forEach && r.kind === 'sparql'))
    if (!unindexed.size) return
    for (const [member, byRule] of [...this.memberReaders]) {
      for (const r of unindexed) byRule.delete(r)
      if (!byRule.size) this.memberReaders.delete(member)
    }
  }

  /**
   * What function rules read through their context (traced), by subject: for each focus, the
   * predicates read ('*': any). With function rules preferred, what a render read of the graph.
   */
  *tracedReads(): Iterable<{ subject: string; focus: string; predicates: ReadonlySet<string> }> {
    for (const [subject, byRule] of this.readers) {
      const byFocus = new Map<string, Set<string>>()
      for (const foci of byRule.values()) {
        for (const [focus, preds] of foci) {
          const owner = focusOf(focus)
          let all = byFocus.get(owner)
          if (!all) byFocus.set(owner, (all = new Set()))
          for (const p of preds) all.add(p)
        }
      }
      for (const [focus, predicates] of byFocus) yield { subject, focus, predicates }
    }
  }

  /** Each rule and focus with output (a member-wise rule's focus, not its members). */
  *produced(): Iterable<{ rule: Rule; focus: string }> {
    for (const [rule, byFocus] of this.outputs) {
      const seen = new Set<string>()
      for (const [key, out] of byFocus) {
        const focus = focusOf(key)
        if (out.length && !seen.has(focus)) seen.add(focus), yield { rule, focus }
      }
    }
  }

  /** Which rule produced a derived node, and for which focus. */
  explain(node: string): { rule: string; focus: string } | undefined {
    for (let focus = owningFocus(node); ; focus = owningFocus(focus)) {
      for (const [rule, byFocus] of this.outputs) {
        const keys = rule.forEach ? [...(this.memberKeys.get(rule)?.get(focus) ?? [])] : [focus]
        for (const key of keys) for (const r of byFocus.get(key) ?? []) if (r.subject.value === node) return { rule: rule.iri, focus }
      }
      if (owningFocus(focus) === focus) return undefined
    }
  }

  /** Remove everything this engine derived from the store. */
  dispose(): void {
    for (const m of this.maintained.values()) m.stop(), m.dispose()
    this.maintained.clear()
    for (const e of this.refs.values()) for (const r of Array.isArray(e) ? e : [e]) this.store.delete(this.quadOf(r))
    this.refs.clear()
    this.refCount = 0
    this.outputs.clear()
    // Nor what it kept to re-run them: nothing it holds outlives it.
    this.readers.clear()
    this.readsOf.clear()
    this.traced.clear()
    this.queryFollowers.clear()
    this.queryFollowersByPredicate.clear()
    this.stale.clear()
    this.memberKeys.clear()
    this.manyValuedMembers.clear()
    this.memberReaders.clear()
    this.dirty.clear()
    this.held.clear()
    this.heldPairs = 0
    this.stopped.clear()
    this.stoppedPairs = 0
    this.deferred.clear()
    this.due = []
    this.next = 0
    this.retyped.clear()
    this.pristine.clear()
    this.evaluations.clear()
    this.inputPairs.clear()
    this.inputPairsByRule.clear()
    this.inputPairCount = 0
    this.watchdog?.released(this)
  }

  // --- the viewer ------------------------------------------------------------

  /** What this engine states about its viewer (l10n:Viewer), by quad key. */
  private viewer = new Map<string, Quad>()
  private viewerRefs = new Map<string, Ref>()

  /**
   * State the viewer's languages as graph data, in this engine's derived graph, so SPARQL
   * rules can read them: the agent standing for this projection is the l10n:Viewer, and
   * each language it prefers is an l10n:Preference with its l10n:code and rank (sem:order 1
   * is the most preferred), and its l10n:formatLocale. Function rules read the same through
   * ctx.languages (and formatLocale).
   */
  private stateViewer() {
    const f = this.store.factory
    const nn = (iri: string) => f.namedNode(iri)
    const g = this.graph
    const next = new Map<string, Quad>()
    const put = (q: Quad) => next.set(quadKey(q), q)
    const languages = languageChain(this.selection.languages ?? [])
    // Always a viewer (its texts are picked even without a preference: untagged, then English).
    put(f.quad(this.agent, nn(RDF_TYPE), nn(L10N.Viewer), g))
    // The locale its numbers are written in (sx:formatNumber's), as function rules pick it.
    put(f.quad(this.agent, nn(L10N.formatLocale), f.literal(formatLocale(languages)), g))
    languages.forEach((code, i) => {
      const pref = nn(mint(this.agent.value, 'prefers-' + (i + 1)))
      put(f.quad(this.agent, nn(L10N.prefers), pref, g))
      put(f.quad(pref, nn(RDF_TYPE), nn(L10N.Preference), g))
      put(f.quad(pref, nn(L10N.code), f.literal(code), g))
      put(f.quad(pref, nn(SEM.order), f.literal(String(i + 1), nn(NS.xsd + 'integer')), g))
    })
    // The prefixes the engine knows (the framework's), as data: SPARQL rules spell IRIs with them.
    for (const [prefix, ns] of Object.entries(NS)) {
      const node = nn(mint(this.agent.value, 'prefix-' + prefix))
      put(f.quad(node, nn(SEM.prefixName), f.literal(prefix), g))
      put(f.quad(node, nn(SEM.namespace), f.literal(ns), g))
    }
    for (const k of this.viewer.keys()) if (!next.has(k)) this.release(this.viewerRefs.get(k)!), this.viewerRefs.delete(k)
    for (const [k, q] of next) if (!this.viewer.has(k)) this.viewerRefs.set(k, this.retain(q))
    this.viewer = next
  }

  /** SPARQL rules that read the viewer's languages re-run for every focus when they change. */
  private markLanguageReaders() {
    const readers = this.rules.filter((r) => r.readsLanguage)
    if (!readers.length) return
    for (const [focus, classes] of this.types) {
      for (const r of readers) if ([...classes].some((c) => this.supers(c).has(r.target))) this.markFocus(r, focus)
    }
  }

  // --- rule bookkeeping ------------------------------------------------------

  private activate(rules: Rule[]) {
    this.rules = rules
    this.strata = [...new Set(rules.map((r) => r.stratum))].sort((a, b) => a - b)
    this.rulesByClass.clear()
    this.mintReadersByClass.clear()
    this.followers.clear()
    this.pathFollowers.clear()
    this.inverseFollowers = []
    // Rules maintained as views: their view says which foci changed; nothing else makes them dirty.
    for (const [r, m] of this.maintained) if (!rules.includes(r)) m.stop(), m.dispose(), this.maintained.delete(r), this.checked.delete(r)
    for (const r of this.rejected) if (!rules.includes(r)) this.rejected.delete(r)
    if (this.maintain) {
      for (const r of rules) {
        if (!r.incremental || r.kind !== 'sparql' || r.forEach || this.maintained.has(r) || this.rejected.has(r)) continue
        const m = this.maintain(r, r.queryParts!.join('?this'))
        if (!m) {
          warn(`<${r.iri}> asks to be maintained (iv:strategy iv:Incremental), but its query cannot be: evaluated as usual`)
          continue
        }
        const stop = m.onChange((foci) => {
          for (const focus of foci) if (this.isInstance(focus, r)) this.markFocus(r, focus)
          // Views step before projections: their dirt is evaluated in the run that follows.
        })
        this.maintained.set(r, { ...m, stop })
      }
    }
    const fed = rules.filter((r) => !this.maintained.has(r))
    this.anywhere.clear()
    this.statementWatchers = rules.filter((r) => r.watchesStatements)
    this.manyValuedRules = rules.filter((r) => r.manyValued.length)
    this.manyValuedPredicates = undefined
    for (const r of [...this.manyValuedMembers.keys()]) if (!this.manyValuedRules.includes(r)) this.manyValuedMembers.delete(r)
    for (const r of rules) for (const p of r.anywhere) this.anywhere.set(p, [...(this.anywhere.get(p) ?? []), r])
    // (A rule with sem:watchesManyValued says what it reads: the marked predicates of its members.)
    this.exact = this.exactOn ? new ExactIndex(this.store.factory, fed.filter((r) => !r.manyValued.length)) : undefined
    // What a rule with exact dependencies declares is not used: its patterns say what it reads.
    const declaring = this.exact ? fed.filter((r) => !this.exact!.has(r)) : fed
    for (const r of declaring) for (const p of r.follows) this.followers.set(p, [...(this.followers.get(p) ?? []), r])
    // A path's first step is followed like a single predicate; every longer prefix by its last step.
    for (const r of declaring) {
      for (const path of r.followPaths) {
        if (/^[*^]/.test(path[0]!)) this.inverseFollowers.push({ rule: r, path: path.slice(0, 1) })
        else if (!(this.followers.get(path[0]!) ?? []).includes(r)) this.followers.set(path[0]!, [...(this.followers.get(path[0]!) ?? []), r])
        for (let k = 2; k <= path.length; k++) {
          if (path[k - 1]!.startsWith('^')) {
            this.inverseFollowers.push({ rule: r, path: path.slice(0, k) })
            continue
          }
          const last = path[k - 1]!.replace(/^\*/, '')
          this.pathFollowers.set(last, [...(this.pathFollowers.get(last) ?? []), { rule: r, path: path.slice(0, k) }])
        }
      }
    }
    this.linkedPredicates = new Set([...this.followers.keys(), ...declaring.flatMap((r) => r.followPaths.flat().filter((p) => !p.startsWith('^')).map((p) => p.replace(/^\*/, '')))])
    for (const r of rules) {
      if (r.kind === 'function' && !this.functions[r.fn!]) throw new Error(`No function registered for "${r.fn}" (rule <${r.iri}>)`)
      if (r.kind === 'sparql' && !this.store.sparql) throw new Error(`Store "${this.store.kind}" cannot run SPARQL rule <${r.iri}>`)
    }
  }

  /** Rebuild the instance and follow-link indexes from the input and derived graphs. */
  private reindex() {
    const f = this.store.factory
    this.types.clear()
    this.instancesOf.clear()
    this.anywhereFoci.clear()
    this.targets.clear()
    this.retypedAll = true
    this.links.clear()
    // (The step counts stay: they are kept by every change the engine hears, whatever its rules are.)
    for (const g of this.graphs) {
      for (const q of this.store.match(null, f.namedNode(RDF_TYPE), null, g)) this.index(q, 1)
      for (const p of this.linkedPredicates) for (const q of this.store.match(null, f.namedNode(p), null, g)) this.index(q, 1)
    }
  }

  private rulesFor(cls: string): Rule[] {
    let rs = this.rulesByClass.get(cls)
    if (!rs) {
      const supers = this.supers(cls)
      this.rulesByClass.set(cls, (rs = this.rules.filter((r) => supers.has(r.target))))
    }
    return rs
  }

  private mintReadersFor(cls: string): Rule[] {
    let rs = this.mintReadersByClass.get(cls)
    if (!rs) this.mintReadersByClass.set(cls, (rs = this.rulesFor(cls).filter((r) => r.readsMinted && !this.exact?.has(r) && !this.maintained.has(r))))
    return rs
  }

  private isInstance(focus: string, rule: Rule): boolean {
    return this.isA(focusOf(focus), rule.target)
  }

  /** Whether a node is an instance of a class (or of a subclass), among the classes rules target. */
  private isA(node: string, cls: string): boolean {
    let targets = this.targets.get(node)
    if (!targets) {
      const classes = this.types.get(node)
      if (!classes) return false
      targets = new Set()
      for (const c of classes) for (const t of this.supers(c)) targets.add(t)
      this.targets.set(node, targets)
    }
    return targets.has(cls)
  }

  private watched(rule: Rule, focus: string, predicate: string): boolean {
    if (rule.watches) return rule.watches.has(predicate) || (!!rule.watchesVia && this.names(focus, rule.watchesVia, predicate)) || (!!rule.watchesMarked && this.marked(predicate, rule.watchesMarked))
    const fn = rule.kind === 'function' ? this.functions[rule.fn!] : undefined
    return fn?.watches ? fn.watches(this.ctx, this.store.factory.namedNode(focus)).has(predicate) : true
  }

  private markDirty(rule: Rule, focus: string) {
    // Input-only rules never hear about instances other rules mint, nor about what
    // higher strata derive (they judge the input, which is settled before them).
    // A pair whose owner left the input may still hold state: it is dirtied to withdraw it
    // (evaluateAll), never to evaluate an owner the input does not type.
    if (rule.inputOnly && (this.derivedTrigger || rule.stratum < this.current || (!this.typedInInput(focusOf(focus)) && !this.ownsPairState(rule, focus)))) return
    if (rule.stratum < this.current) {
      throw new Error(`Stratification violation: stratum ${this.current} invalidated <${rule.iri}> (stratum ${rule.stratum}) for <${focus}>. If that rule judges only the input, mark its rendering sem:inputOnly true; otherwise move it above stratum ${this.current} (docs/COMPONENTS.md, "Strata and layers")`)
    }
    let byRule = this.dirty.get(rule.stratum)
    if (!byRule) this.dirty.set(rule.stratum, (byRule = new Map()))
    let foci = byRule.get(rule)
    if (!foci) byRule.set(rule, (foci = new Set()))
    foci.add(focus)
    // Dirty again: it is evaluated now, not as held or stopped work.
    if (this.heldPairs && this.held.get(rule.stratum)?.get(rule)?.delete(focus)) this.heldPairs--
    if (this.stoppedPairs && this.stopped.get(rule)?.delete(focus)) this.stoppedPairs--
    if (rule.inputOnly) this.indexInputPair(rule, focus)
  }

  /**
   * Whether an input-only pair holds state: output, traced reads, followed queries, a member
   * registration, or work dirty, held or stopped (parked work is indexed in `deferred`). A fixed
   * number of lookups.
   */
  private ownsPairState(rule: Rule, key: string): boolean {
    const member = memberOf(key)
    return !!(
      this.outputs.get(rule)?.has(key) ||
      this.readsOf.get(rule)?.has(key) ||
      this.traced.get(rule)?.has(key) ||
      this.queryFollowers.get(rule)?.has(key) ||
      (member !== undefined && this.memberReaders.get(member)?.get(rule)?.has(key)) ||
      this.dirty.get(rule.stratum)?.get(rule)?.has(key) ||
      this.held.get(rule.stratum)?.get(rule)?.has(key) ||
      this.stopped.get(rule)?.has(key)
    )
  }

  /** Index an input-only pair that now holds state. */
  private indexInputPair(rule: Rule, key: string) {
    const owner = focusOf(key)
    let byRule = this.inputPairs.get(owner)
    if (!byRule) this.inputPairs.set(owner, (byRule = new Map()))
    let keys = byRule.get(rule)
    if (!keys) byRule.set(rule, (keys = new Set()))
    if (keys.has(key)) return
    keys.add(key)
    let byKey = this.inputPairsByRule.get(rule)
    if (!byKey) this.inputPairsByRule.set(rule, (byKey = new Set()))
    byKey.add(key)
    this.inputPairCount++
  }

  /** Index an input-only pair, or drop it, by whether it holds state now (after a commit, parking, retirement). */
  private syncInputPair(rule: Rule, key: string) {
    if (!rule.inputOnly) return
    if (this.ownsPairState(rule, key)) return this.indexInputPair(rule, key)
    const owner = focusOf(key)
    const byRule = this.inputPairs.get(owner)
    const keys = byRule?.get(rule)
    if (!keys?.delete(key)) return
    this.inputPairCount--
    const byKey = this.inputPairsByRule.get(rule)!
    byKey.delete(key)
    if (!byKey.size) this.inputPairsByRule.delete(rule)
    if (!keys.size) byRule!.delete(rule)
    if (!byRule!.size) this.inputPairs.delete(owner)
  }

  /** Whether a node is typed in one of the input graphs (not only by a rule's output). */
  private typedInInput(focus: string): boolean {
    let typed = this.typedIn.get(focus)
    if (typed === undefined) {
      const f = this.store.factory
      this.typedIn.set(focus, (typed = this.holds(f.namedNode(focus), f.namedNode(RDF_TYPE), null, this.inputGraphKeys)))
    }
    return typed
  }

  /**
   * Whether a pattern matches in one of the graphs `keys` names (by value, '' for the default
   * graph): one lookup across all graphs where that is as cheap as one (store.crossGraphMatch),
   * else graph by graph.
   */
  private holds(s: Term | null, p: Term, o: Term | null, keys: ReadonlySet<string>): boolean {
    if (!this.store.crossGraphMatch) return this.graphs.some((g) => keys.has(g.value) && this.store.match(s, p, o, g).length > 0)
    for (const q of this.store.match(s, p, o)) if (keys.has(q.graph.value)) return true
    return false
  }

  /** The matches of a pattern in this projection's graphs: one lookup across them all where that is as cheap as one (store.crossGraphMatch). */
  private matchAll(s: Term | null, p: Term | null, o: Term | null): Quad[] {
    if (!this.store.crossGraphMatch) return this.graphs.flatMap((g) => this.store.match(s, p, o, g))
    return this.store.match(s, p, o).filter((q) => this.graphKeys.has(q.graph.value))
  }

  /** Dirty a rule for a focus: for a member-wise rule, every current and previous member. */
  /**
   * A rule that follows its way to a changed node (sem:follows): its pairs, but for a function
   * rule's pairs whose reads were traced, which that node's change re-runs only if they read it.
   */
  private markFollower(rule: Rule, focus: string) {
    const traced = rule.kind === 'function' ? this.traced.get(rule) : undefined
    if (traced?.size) this.markFocus(rule, focus, (key) => !traced.has(key))
    else this.markFocus(rule, focus)
  }

  private markFocus(rule: Rule, focus: string, keep?: (key: string) => boolean) {
    if (!rule.forEach) return keep && !keep(focus) ? undefined : this.markDirty(rule, focus)
    // Its own writes never re-dirty it: one member's output about the focus (a result it records
    // there) does not re-run the other members.
    if (this.committing?.rule === rule && focusOf(this.committing.focus) === focus) return
    const f = this.store.factory
    // (sem:watchesManyValued: its members are the nodes it says something about, kept by the engine.)
    if (rule.manyValued.length) for (const m of this.membersOf(rule)) (!keep || keep(focus + SEP + m)) && this.markDirty(rule, focus + SEP + m)
    else if ((rule.requires.length && !this.hasAny(focus, rule.requires)) || (rule.unless.length && this.hasAny(focus, rule.unless))) {
      // A focus the rule does not run for has no members to visit (a board's cards, for the shapes layer's
      // check of a c:validated component's items): only the pairs it had, below, which retract.
    } else {
      for (const g of this.graphs) {
        for (const q of this.store.match(f.namedNode(focus), f.namedNode(rule.forEach), null, g)) {
          if (q.object.termType === 'NamedNode' && (!keep || keep(focus + SEP + q.object.value))) this.markDirty(rule, focus + SEP + q.object.value)
        }
      }
    }
    for (const key of this.memberKeys.get(rule)?.get(focus) ?? []) if (!keep || keep(key)) this.markDirty(rule, key)
  }

  /** Whether a member-wise pair's link (`focus forEach member`) still holds. */
  private linked(rule: Rule, key: string): boolean {
    const member = memberOf(key)
    if (!rule.forEach || member === undefined) return true
    if (rule.manyValued.length) return this.membersOf(rule).has(member)
    const f = this.store.factory
    return this.holds(f.namedNode(focusOf(key)), f.namedNode(rule.forEach), f.namedNode(member), this.graphKeys)
  }

  // --- change propagation ----------------------------------------------------

  /** Keep the instance and follow-link indexes current. */
  private index(q: Quad, sign: 1 | -1) {
    const s = q.subject.value
    const p = q.predicate.value
    if (p === RDF_TYPE && this.rulesFor(q.object.value).length) {
      let classes = this.types.get(s)
      const cls = q.object.value
      if (sign > 0) {
        if (!classes) this.types.set(s, (classes = new Set()))
        if (this.exact && !classes.has(cls)) for (const r of this.rulesFor(cls)) this.instancesOf.set(r, (this.instancesOf.get(r) ?? 0) + 1)
        classes.add(cls)
      } else if (classes) {
        if (this.exact && classes.has(cls)) for (const r of this.rulesFor(cls)) this.instancesOf.set(r, (this.instancesOf.get(r) ?? 1) - 1)
        classes.delete(cls)
        if (!classes.size) this.types.delete(s)
      }
      this.targets.delete(s)
      for (const r of this.rulesFor(cls)) {
        if (!r.anywhere.length && !r.manyValued.length) continue
        let foci = this.anywhereFoci.get(r)
        if (!foci) this.anywhereFoci.set(r, (foci = new Set()))
        if (sign > 0) foci.add(s)
        else if (!this.isInstance(s, r)) foci.delete(s)
      }
      if (this.deferred.hasFocus(s)) this.retyped.add(s)
    }
    // (List cells are blank nodes: a path may go through them.)
    if (this.linkedPredicates.has(p) && (q.object.termType === 'NamedNode' || q.object.termType === 'BlankNode')) {
      const o = q.object.value
      const byPred = this.links.get(o)
      const had = small.get(byPred, p)
      const now = sign > 0 ? small.add(had, s) : small.remove(had, s)
      // (A Set is changed in place: the same holder back, nothing to store.)
      if (now !== had) {
        const next = small.put(byPred, p, now)
        if (next === undefined) this.links.delete(o)
        else if (next !== byPred) this.links.set(o, next)
      }
    }
  }

  private propagate(q: Quad, sign: 1 | -1) {
    this.countStep(q, sign)
    const outer = this.derivedTrigger
    // Only the discovery of minted instances (a derived rdf:type) is hidden from
    // input-only rules; what they read still re-runs them as usual.
    this.derivedTrigger = q.predicate.value === RDF_TYPE && q.graph.equals(this.graph)
    if (sign < 0 && this.exact) {
      this.removedBatch.push(q)
      for (const k of ['s' + termKey(q.subject), 'p' + q.predicate.value, 'o' + termKey(q.object)]) {
        const list = this.removedBy.get(k)
        if (list) list.push(q)
        else this.removedBy.set(k, [q])
      }
    }
    try {
      this.propagateQuad(q, sign)
    } finally {
      this.derivedTrigger = outer
    }
  }

  private propagateQuad(q: Quad, sign: 1 | -1) {
    const s = q.subject.value
    const p = q.predicate.value
    // Removing a type: dirty its rules while the instance is still indexed, so
    // they re-run, find the focus gone, and retract their output.
    if (p === RDF_TYPE) for (const r of this.rulesFor(q.object.value)) this.markFocus(r, s)
    if (sign < 0) this.index(q, sign)
    // A rule never reads its focus's own placement (where a parent put it) or
    // provenance, so those triples about a focus don't invalidate it.
    const classes = isPlacementOrProvenance(p) ? undefined : this.types.get(s)
    if (classes) {
      for (const c of classes) {
        for (const r of this.rulesFor(c)) {
          // A member link touches only that member's evaluation.
          if (r.forEach === p) {
            if (q.object.termType === 'NamedNode') this.markDirty(r, s + SEP + q.object.value)
          } else if (this.exact?.has(r) || this.maintained.has(r)) {
            // Its patterns say which of the focus's triples it reads (below); what decides whether it runs at all, here.
            if (r.requires.includes(p) || r.unless.includes(p)) this.markFocus(r, s)
          } else if (this.watched(r, s, p)) this.markFocus(r, s)
        }
      }
    }
    // Nor a followed node's: where a parent put it is rendered output, not what a rule follows it for
    // (a description list follows the node it describes, which may be a component placed at stratum 0).
    const back = isPlacementOrProvenance(p) ? undefined : this.links.get(s)
    if (back) {
      // Which nodes name the predicate along a rule's paths, found from the predicate (once per path set):
      // a node many components follow (the app's state, which every page's controls name) costs the few
      // that name this predicate, not every one that follows it.
      let named: Map<string[][], Set<string>> | undefined
      for (let i = 0; i < back.length; i += 2) {
        const fp = back[i] as string
        const subjects = back[i + 1] as SmallSet
        for (const r of this.followers.get(fp) ?? []) {
          const byPath = small.size(subjects) > 8 && r.watches && r.watchesVia && !r.watchesMarked && !r.watches.has(p)
          if (byPath) {
            named ??= new Map()
            let namers = named.get(r.watchesVia!)
            if (!namers) named.set(r.watchesVia!, (namers = this.namers(r.watchesVia!, p)))
            for (const x of namers) if (small.has(subjects, x) && this.isInstance(x, r)) this.markFollower(r, x)
            continue
          }
          for (const x of small.members(subjects)) if (this.isInstance(x, r) && this.watched(r, x, p)) this.markFollower(r, x)
        }
        // Along a path: back from the nodes linking here, one step at a time, to the foci.
        for (const { rule: r, path } of this.pathFollowers.get(fp) ?? []) {
          // The last step was taken (into this node); a repeated last step may also have been taken before.
          const start = path[path.length - 1]!.startsWith('*') ? this.backClosure(small.members(subjects), fp) : new Set(small.members(subjects))
          for (const x of this.walkBack(start, path.slice(0, -1))) if (this.isInstance(x, r) && this.watched(r, x, p)) this.markFollower(r, x)
        }
      }
    }
    // Along a path whose last step is against a predicate: from this node itself.
    // (Rendered output - RDF/HTML structure, placement, provenance - is never what a path follows,
    // and a rule that watches predicates is not walked to for others: this runs for every triple.)
    if (this.inverseFollowers.length && q.subject.termType === 'NamedNode' && !isPlacementOrProvenance(p) && !(p === RDF_TYPE && q.object.value.startsWith(H.ns))) {
      // Followers often share their last step: each lookup from this node is made once.
      const memo = new Map<string, string[]>()
      for (const { rule: r, path } of this.inverseFollowers) {
        const last = path[path.length - 1]!
        if (last.startsWith('^@')) {
          // Against a predicate named in the data: only one some node names that way, and only to the foci that name it.
          const via = last.slice(2).split(' ')
          const f = this.store.factory
          if (!this.holds(null, f.namedNode(via[via.length - 1]!), q.predicate, this.graphKeys)) continue
          for (const x of this.walkBack(new Set([s]), [...path.slice(0, -1), '^' + p], sign < 0 ? q : undefined, memo)) if (this.isInstance(x, r) && this.names(x, [via], p)) this.markFocus(r, x)
          continue
        }
        if (r.watches && !r.watchesVia && !r.watchesMarked && !r.watches.has(p)) continue
        for (const x of this.walkBack(new Set([s]), path, sign < 0 ? q : undefined, memo)) if (this.isInstance(x, r) && this.watched(r, x, p)) this.markFollower(r, x)
      }
    }
    // Function rules that read this subject (traced) re-run if they read this predicate.
    const readers = this.readers.get(s)
    if (readers) {
      for (const [r, foci] of readers) {
        if (r.stratum < this.current) continue
        for (const [focus, preds] of foci) {
          if (this.committing?.rule === r && this.committing.focus === focus) continue
          if (preds.has('*') || preds.has(p)) this.markDirty(r, focus)
        }
      }
    }
    // Member-wise SPARQL rules read their members: a member's change re-runs its pairs.
    const pairs = this.memberReaders.get(s)
    if (pairs && !isPlacementOrProvenance(p)) {
      for (const [r, keys] of pairs) {
        if (r.stratum < this.current || this.exact?.has(r)) continue
        for (const key of keys) if (!(this.committing?.rule === r && this.committing.focus === key) && this.memberWatched(r, key, p)) this.markDirty(r, key)
      }
    }
    // Function rules that follow a query re-run if the triple matches what it reads.
    if (this.queryFollowersByPredicate.size) {
      this.touchFollowers(this.queryFollowersByPredicate.get(p), q)
      this.touchFollowers(this.queryFollowersByPredicate.get('*'), q)
    }
    // Rules that read what was minted under their focus (e.g. the tooltip layer)
    // re-run when a lower stratum changes it.
    const owner = owningFocus(s)
    if (owner !== s) {
      const ownerClasses = this.types.get(owner)
      if (ownerClasses) {
        for (const c of ownerClasses) for (const r of this.mintReadersFor(c)) if (r.stratum > this.current) this.markFocus(r, owner)
      }
    }
    // Rules that read this predicate on any node (sem:watchesAnywhere): each of their foci.
    for (const r of this.anywhere.get(p) ?? []) for (const focus of this.anywhereFoci.get(r) ?? []) this.markFocus(r, focus)
    // Rules that read the statements made with their focus (sem:watchesStatements): that focus,
    // unless a higher stratum made the statement (which the rule, evaluated before it, never reads).
    for (const r of this.statementWatchers) if (r.stratum >= this.current && this.isInstance(p, r)) this.markFocus(r, p)
    if (this.exact) this.propagateExact(q)
    if (sign > 0) this.index(q, sign)
  }

  /**
   * sem:watchesManyValued: what a change in the input makes due, member by member. A node's values
   * count before and after the change: a node that gains a second value joins the rule's members
   * (its pairs are evaluated), one left with a single value leaves (they are withdrawn), and one
   * whose values change while it has two or more is evaluated again. A text replaced by another
   * (one value, then one value) costs nothing, and neither does what a rule derives. A predicate
   * marked, or no longer marked, changes what the rules read: every member is read again.
   */
  private noteManyValued(delta: Delta) {
    if (!this.manyValuedRules.length) return
    for (const r of this.manyValuedRules) {
      if (!delta.add.some((q) => r.manyValued.includes(q.predicate.value)) && !delta.remove.some((q) => r.manyValued.includes(q.predicate.value))) continue
      this.manyValuedPredicates = undefined
      this.manyValuedMembers.delete(r)
      for (const focus of this.anywhereFoci.get(r) ?? []) this.markFocus(r, focus)
    }
    const marked = this.markedPredicates()
    // Per node and predicate: how many values the change added, less those it removed.
    const net = new Map<string, { q: Quad; rules: Rule[]; n: number }>()
    for (const [qs, w] of [[delta.add, 1], [delta.remove, -1]] as const) {
      for (const q of qs) {
        if (q.subject.termType !== 'NamedNode' || q.object.termType !== 'Literal' || !this.inputGraphKeys.has(q.graph.value)) continue
        const rules = marked.get(q.predicate.value)
        if (!rules) continue
        const k = q.subject.value + ' ' + q.predicate.value
        const e = net.get(k)
        if (e) e.n += w
        else net.set(k, { q, rules, n: w })
      }
    }
    const input = this.inputGraphs()
    for (const { q, rules, n } of net.values()) {
      const s = q.subject.value
      const values = this.valueCount(s, q.predicate.value, input)
      for (const r of rules) {
        // (A rule whose members are read again below hears this change then.)
        const members = this.manyValuedMembers.get(r)
        if (!members) continue
        // What another rendering derives per focus (sem:leavesTo: a component's own translated label)
        // is not this rule's: changing it, by a reaction or a view, costs this rule nothing.
        if (this.leftTo(r, s, q.predicate.value)) continue
        const was = members.has(s)
        // Two values here make a member; fewer leave one only if no other text of it has two (a scan
        // of its texts, for a member alone).
        const is = values >= 2 || (was && this.manyValued(r, s, input))
        if (is) members.add(s)
        else members.delete(s)
        if (was === is && values < 2 && values - n < 2) continue
        for (const focus of this.anywhereFoci.get(r) ?? []) this.markDirty(r, focus + SEP + s)
      }
    }
  }

  /** The predicates the rules with sem:watchesManyValued read (those with one of their marks, in the input), and which rules read each. */
  private markedPredicates(): Map<string, Rule[]> {
    if (this.manyValuedPredicates) return this.manyValuedPredicates
    const f = this.store.factory
    const by = new Map<string, Rule[]>()
    for (const r of this.manyValuedRules) {
      for (const m of r.manyValued) {
        for (const g of this.inputGraphs()) for (const q of this.store.match(null, f.namedNode(m), null, g)) if (!by.get(q.subject.value)?.includes(r)) by.set(q.subject.value, [...(by.get(q.subject.value) ?? []), r])
      }
    }
    return (this.manyValuedPredicates = by)
  }

  private inputGraphs(): Quad_Graph[] {
    return this.graphs.filter((g) => this.inputGraphKeys.has(g.value))
  }

  /** How many distinct literal values a node has for a predicate, in the input. */
  private valueCount(s: string, p: string, input = this.inputGraphs()): number {
    const f = this.store.factory
    const values = new Set<string>()
    for (const g of input) for (const q of this.store.match(f.namedNode(s), f.namedNode(p), null, g)) if (q.object.termType === 'Literal') values.add(q.object.value + '@' + q.object.language)
    return values.size
  }

  /** sem:leavesTo: whether what this predicate says of this node is another rendering's to derive. */
  private leftTo(rule: Rule, s: string, p: string): boolean {
    return rule.leavesTo.some((l) => l.predicates.includes(p) && this.isA(s, l.target))
  }

  /** Whether a node is one a rule with sem:watchesManyValued says something about: two values or more of a predicate it reads. */
  private manyValued(rule: Rule, s: string, input = this.inputGraphs()): boolean {
    for (const [p, rules] of this.markedPredicates()) if (rules.includes(rule) && !this.leftTo(rule, s, p) && this.valueCount(s, p, input) >= 2) return true
    return false
  }

  /** A rule with sem:watchesManyValued: its members, read from the input when first asked. */
  private membersOf(rule: Rule): Set<string> {
    let members = this.manyValuedMembers.get(rule)
    if (members) return members
    members = new Set()
    const f = this.store.factory
    for (const [p, rules] of this.markedPredicates()) {
      if (!rules.includes(rule)) continue
      const values = new Map<string, Set<string>>()
      for (const g of this.inputGraphs()) {
        for (const q of this.store.match(null, f.namedNode(p), null, g)) {
          if (q.subject.termType !== 'NamedNode' || q.object.termType !== 'Literal') continue
          let v = values.get(q.subject.value)
          if (!v) values.set(q.subject.value, (v = new Set()))
          v.add(q.object.value + '@' + q.object.language)
        }
      }
      for (const [s, v] of values) if (v.size >= 2 && !this.leftTo(rule, s, p)) members.add(s)
    }
    this.manyValuedMembers.set(rule, members)
    return members
  }

  /** Rules with exact dependencies: the foci a changed triple reaches through their patterns. */
  private propagateExact(q: Quad) {
    const stats = this.stats
    // Not probed: a rule below the stratum running (its output is settled; reading what is above it
    // is a stratification error, counted), one with no instance, one whose foci all wait to run anyway.
    const skip = (r: Rule) => r.stratum < this.current || !this.instancesOf.get(r) || this.pristine.has(r)
    for (const [r, keys] of this.exact!.touched(q, this.exactLookup(), skip)) {
      stats.probes = (stats.probes ?? 0) + 1
      const mark = (focus: string, member?: string) => {
        if (!this.isInstance(focus, r)) return
        const key = member === undefined ? focus : focus + SEP + member
        if (this.committing?.rule === r && this.committing.focus === key) return
        stats.probed = (stats.probed ?? 0) + 1
        if (member === undefined) this.markFocus(r, focus)
        else this.markDirty(r, key)
      }
      if (keys === 'global' || keys.some((k) => !k[0])) {
        for (const focus of this.types.keys()) mark(focus)
        continue
      }
      for (const k of keys) {
        if (k[0]!.termType !== 'NamedNode') continue
        mark(k[0]!.value, r.forEach && k[1]?.termType === 'NamedNode' ? k[1].value : undefined)
      }
    }
  }

  /** Lookups over the graphs rules read, with the batch's removed triples put back (old and new state together). */
  private exactLookup(): Lookup {
    return probeLookup({ store: this.store, graphs: this.graphs, removed: this.removedBatch, removedBy: this.removedBy, graphMode: 'any' })
  }

  private touchFollowers(followers: Set<Follower> | undefined, q: Quad) {
    if (!followers) return
    const s = q.subject.value
    const p = q.predicate.value
    for (const f of followers) {
      if (this.stale.has(f)) continue
      if (this.committing?.rule === f.rule && this.committing.focus === f.focus) continue
      // What the rule (or a layer over it) renders under its focus is not what it read.
      const focus = focusOf(f.focus)
      if (s === focus || s.startsWith(focus + '/~')) continue
      if (!f.reads.some((r) => matchesRead(r, s, p, q.object))) continue
      if (f.rule.refresh === 'now') {
        if (f.rule.stratum >= this.current) this.markDirty(f.rule, f.focus)
      } else if (this.demand && !f.rule.always && !this.demand(focus) && !this.warmsNow(f.focus)) {
        // Not shown: it waits, parked, until it is (no frame needed).
        this.deferred.add(f.rule, f.focus)
        this.retyped.add(focus)
      } else {
        const first = !this.stale.size
        this.stale.add(f)
        if (first) this.onStale?.()
      }
    }
  }

  /** Replace a (rule, focus) pair's followed query reads. */
  private recordFollowing(rule: Rule, focus: string, reads: ReadPattern[]) {
    this.forgetFollowing(rule, focus)
    if (!reads.length) return
    const f: Follower = { rule, focus, reads }
    let byFocus = this.queryFollowers.get(rule)
    if (!byFocus) this.queryFollowers.set(rule, (byFocus = new Map()))
    byFocus.set(focus, f)
    for (const p of new Set(reads.map((r) => r.p ?? '*'))) {
      let set = this.queryFollowersByPredicate.get(p)
      if (!set) this.queryFollowersByPredicate.set(p, (set = new Set()))
      set.add(f)
    }
  }

  private forgetFollowing(rule: Rule, focus: string) {
    const byFocus = this.queryFollowers.get(rule)
    const f = byFocus?.get(focus)
    if (!f) return
    byFocus!.delete(focus)
    if (!byFocus!.size) this.queryFollowers.delete(rule)
    this.stale.delete(f)
    for (const p of new Set(f.reads.map((r) => r.p ?? '*'))) {
      const set = this.queryFollowersByPredicate.get(p)
      set?.delete(f)
      if (set && !set.size) this.queryFollowersByPredicate.delete(p)
    }
  }

  private forgetAllFollowing(rule: Rule) {
    for (const focus of [...(this.queryFollowers.get(rule)?.keys() ?? [])]) this.forgetFollowing(rule, focus)
  }

  // --- evaluation ------------------------------------------------------------

  private run() {
    const wd = this.watchdog
    if (wd) return wd.turn(() => this.runWatched(wd))
    let failure: { error: unknown } | undefined
    try {
      for (const stratum of this.strata) {
        this.current = stratum
        for (let batch = this.dirty.get(stratum); batch?.size; batch = this.dirty.get(stratum)) {
          this.dirty.set(stratum, new Map())
          for (const [rule, foci] of batch) this.evaluateGuarded(rule, foci)
        }
      }
    } finally {
      this.current = -Infinity
      this.evaluations.clear()
      this.typedIn.clear()
      failure = this.failure
      this.failure = undefined
    }
    this.provenanceIfWanted()
    this.emit()
    rethrow(failure)
  }

  /** The first error of the run under way (evaluateGuarded), thrown once the run is over. */
  private failure?: { error: unknown }

  /**
   * Evaluate a rule's foci, whatever one of them throws (a stratification violation, a rule that
   * does not settle, a SPARQL error, a blank node): the batch is not lost. On an error its foci are
   * evaluated again one at a time, so every pair that does not throw is brought up to date; one that
   * does keeps what its last commit recorded (commit keeps that equal to what it holds) and is due
   * again when its input changes, as any pair. The first error is thrown when the run is over, after
   * the other rules and strata have run and the change is reported.
   */
  private evaluateGuarded(rule: Rule, foci: Set<string>): Leftover | undefined {
    try {
      return this.evaluate(rule, foci)
    } catch (e) {
      this.failure ??= { error: e }
      // (Parked foci and those already withdrawn left the set; evaluating the others again changes nothing they hold.)
      let left: Leftover | undefined
      for (const focus of [...foci]) {
        try {
          const l = this.evaluate(rule, new Set([focus]))
          if (l) (left ??= { foci: new Set(), interrupted: l.interrupted }), l.foci.forEach((f) => left!.foci.add(f))
        } catch {
          // The pair failed: it is no longer dirty, so an input-only pair is indexed for what else it holds.
          if (rule.inputOnly) this.syncInputPair(rule, focus)
        }
      }
      return left
    }
  }


  /**
   * A run within a turn's budget. Between rule batches (and every few evaluations within one) the
   * watchdog is asked whether the turn is over budget; if it is, everything still dirty is held:
   * set aside, as it is, until continueHeld() or stopHeld(). Strata below the one it stopped in are
   * complete; every derived triple comes from a complete evaluation. What changed so far is
   * reported as usual, so the page shows it (and can show that it is not finished).
   */
  private runWatched(wd: Watchdog) {
    let suspended = false
    let interrupted = false
    let failure: { error: unknown } | undefined
    const ms = wd.remaining()
    if (ms !== undefined) this.store.setDeadline?.(Date.now() + ms)
    try {
      outer: for (const stratum of this.strata) {
        this.current = stratum
        for (let batch = this.dirty.get(stratum); batch?.size; batch = this.dirty.get(stratum)) {
          this.dirty.set(stratum, new Map())
          // Over budget: this rule's unevaluated foci, and the rules after it in the batch, are held.
          let stop: Rule | undefined
          let left: Leftover | undefined
          for (const [rule, foci] of batch) {
            if (stop) {
              if (foci.size) this.hold(rule, foci)
              continue
            }
            if (wd.due() || this.overOutput(wd)) {
              stop = rule
              if (foci.size) this.hold(rule, foci)
              continue
            }
            left = this.evaluateGuarded(rule, foci)
            if (left) (stop = rule), this.hold(rule, left.foci), (interrupted = left.interrupted)
          }
          if (stop) {
            suspended = true
            break outer
          }
        }
      }
    } finally {
      this.current = -Infinity
      this.evaluations.clear()
      this.typedIn.clear()
      if (ms !== undefined) this.store.setDeadline?.(undefined)
      failure = this.failure
      this.failure = undefined
    }
    if (suspended) {
      // Everything else that is dirty waits too (higher strata read what is held).
      for (const [stratum, byRule] of this.dirty) for (const [r, fs] of byRule) if (fs.size) this.hold(r, fs, stratum)
      this.dirty.clear()
      wd.suspended(this, interrupted)
    }
    if (!suspended) this.provenanceIfWanted()
    this.emit()
    rethrow(failure)
  }

  private hold(rule: Rule, foci: Iterable<string>, stratum = rule.stratum) {
    let byRule = this.held.get(stratum)
    if (!byRule) this.held.set(stratum, (byRule = new Map()))
    let set = byRule.get(rule)
    if (!set) byRule.set(rule, (set = new Set()))
    for (const f of foci) {
      if (!set.has(f)) set.add(f), this.heldPairs++
      if (rule.inputOnly) this.indexInputPair(rule, f)
    }
  }

  /** (rule, focus) pairs a suspended run set aside, still to evaluate. */
  get heldCount(): number {
    return this.heldPairs
  }

  /** Pairs a stopped stall left out of date. */
  get stoppedCount(): number {
    return this.stoppedPairs
  }

  /** The foci of held (or stopped) pairs, at most `n`: what is out of date. */
  heldFoci(n = 50, which: 'held' | 'stopped' = 'held'): string[] {
    const out = new Set<string>()
    const sets = which === 'held' ? [...this.held.values()].flatMap((m) => [...m.values()]) : [...this.stopped.values()]
    for (const fs of sets) for (const f of fs) if (out.add(focusOf(f)).size >= n) return [...out]
    return [...out]
  }

  /**
   * Evaluate held work, within the open turn (a slice: the runtime calls this in a turn with a
   * small budget, and yields between slices). Returns whether work is still held.
   */
  continueHeld(): boolean {
    if (!this.heldPairs) return false
    for (const [stratum, byRule] of this.held) for (const [r, fs] of byRule) for (const f of fs) this.markDirtyAt(r, f, stratum)
    this.held.clear()
    this.heldPairs = 0
    this.run()
    if (!this.heldPairs) this.watchdog?.released(this)
    return this.heldPairs > 0
  }

  /**
   * Drop held work: the stall is stopped. Pairs whose focus is gone (or no longer linked) are
   * retracted, which costs no query, so nothing is shown for what no longer exists; the rest keep
   * the output of their last complete evaluation and are recorded as stopped (out of date) until
   * their input changes again (they are then evaluated as usual) or retryStopped() runs them.
   * What the retractions dirty is stopped too: stopping evaluates nothing.
   */
  stopHeld(): number {
    const held = this.held
    this.held = new Map()
    this.heldPairs = 0
    const stop = (rule: Rule, focus: string) => {
      let set = this.stopped.get(rule)
      if (!set) this.stopped.set(rule, (set = new Set()))
      if (!set.has(focus)) set.add(focus), this.stoppedPairs++
      if (rule.inputOnly) this.indexInputPair(rule, focus)
    }
    for (const byRule of held.values()) {
      for (const [rule, foci] of byRule) {
        for (const focus of foci) {
          if (!this.isInstance(focus, rule) || !this.linked(rule, focus)) this.commit(rule, focus, [])
          else stop(rule, focus)
        }
      }
    }
    for (const byRule of this.dirty.values()) for (const [rule, foci] of byRule) for (const focus of foci) stop(rule, focus)
    this.dirty.clear()
    this.watchdog?.released(this)
    this.emit()
    return this.stoppedPairs
  }

  /** Evaluate the pairs a stopped stall left out of date (under the turn's budget, as any run). */
  retryStopped(): void {
    if (!this.stoppedPairs) return
    const stopped = this.stopped
    this.stopped = new Map()
    this.stoppedPairs = 0
    for (const [rule, foci] of stopped) {
      for (const focus of foci) {
        this.markDirty(rule, focus)
        // (An input-only pair whose owner left the input in the meantime was retired then.)
        this.syncInputPair(rule, focus)
      }
    }
    this.run()
  }

  /** Dirty a pair at the stratum it was held in (the stratum check passed when it was first dirtied). */
  private markDirtyAt(rule: Rule, focus: string, stratum: number) {
    let byRule = this.dirty.get(stratum)
    if (!byRule) this.dirty.set(stratum, (byRule = new Map()))
    let foci = byRule.get(rule)
    if (!foci) byRule.set(rule, (foci = new Set()))
    foci.add(focus)
  }

  /** Report the run's net change to listeners. */
  private emit() {
    // Also the end of a stopped stall's retractions, which run outside a run.
    this.typedIn.clear()
    this.removedBatch = []
    this.removedBy.clear()
    const { add, remove } = this.pending
    if (!add.size && !remove.size) return
    this.pending = { add: new Map(), remove: new Map() }
    const delta = { add: [...add.values()], remove: [...remove.values()] }
    for (const l of this.listeners) l(delta)
  }

  private evaluate(rule: Rule, foci: Set<string>): Leftover | undefined {
    // Recorded from the end of this run (adding it mid-run would reach rules of strata already done).
    if (!this.provenance && this.provenanceReaders && (this.provenanceReaders.has(rule.slot) || (this.provenanceFoci!.size && [...foci].some((x) => this.provenanceFoci!.has(focusOf(x)) && this.demand?.(focusOf(x)) !== false)))) this.provenanceWanted = rule.iri
    this.pristine.delete(rule)
    const t = performance.now()
    const wd = this.watchdog
    const w0 = wd ? wd.clock() : 0
    let left: Leftover | undefined
    try {
      left = this.evaluateAll(rule, foci)
      return left
    } finally {
      // What was evaluated: the foci left in the set (parked ones were taken out), less those held.
      const n = foci.size - (left?.foci.size ?? 0)
      const entry = this.stats.byRule.get(rule.iri) ?? { runs: 0, ms: 0 }
      const ms = performance.now() - t
      // (rule, focus) evaluations, whether one query answered several of them or not.
      entry.runs += n
      entry.ms += ms
      this.stats.byRule.set(rule.iri, entry)
      if (wd) wd.note('rule', rule.iri, wd.focus, n, wd.clock() - w0)
    }
  }

  private evaluateAll(rule: Rule, foci: Set<string>): Leftover | undefined {
    const wd = this.watchdog
    if (wd) (wd.rule = rule.iri), (wd.focus = foci.values().next().value)
    if (rule.inputOnly) {
      // An owner the input no longer types (a rule may still type it): what the pair held is
      // withdrawn before demand could park it, and no function or query runs for it.
      for (const focus of foci) {
        if (this.typedInInput(focusOf(focus))) continue
        this.withdrawInputPair(rule, focus)
        foci.delete(focus)
      }
      if (!foci.size) return
    }
    if (this.demand && !rule.always && (!this.warming || performance.now() >= this.warmUntil)) {
      // Park undemanded foci (retractions always run, so nothing stale stays visible).
      // (Deleting the entry being visited from a Set does not disturb the iteration.)
      for (const focus of foci) {
        if (this.isInstance(focus, rule) && !this.demand(focusOf(focus)) && !this.warmsNow(focus)) {
          this.deferred.add(rule, focus)
          foci.delete(focus)
          if (rule.inputOnly) this.syncInputPair(rule, focus)
        } else this.deferred.delete(rule, focus)
      }
      if (!foci.size) return
    }
    if (this.waits) {
      // What reads data not in memory waits for it, keeping what it derived (retractions still run).
      for (const focus of foci) {
        if (!this.isInstance(focus, rule) || !this.waits(rule, focusOf(focus))) continue
        let w = this.waiting.get(rule)
        if (!w) this.waiting.set(rule, (w = new Set()))
        w.add(focus)
        foci.delete(focus)
      }
      if (!foci.size) return
    }
    if (this.warming) for (const focus of foci) this.startWarming(focusOf(focus))
    // A rule that requires a property its focus doesn't have (or is not for one it has) has nothing to say about it.
    if (rule.requires.length || rule.unless.length) {
      for (const focus of foci) {
        const node = focusOf(focus)
        if ((rule.requires.length && !this.hasAny(node, rule.requires)) || (rule.unless.length && this.hasAny(node, rule.unless))) {
          this.commit(rule, focus, [])
          foci.delete(focus)
        }
      }
      if (!foci.size) return
    }
    // A rule maintained as a view: each focus's output is the view's (checked once against an evaluation).
    const m = this.maintained.get(rule)
    if (m) {
      const live = [...foci].filter((focus) => this.isInstance(focus, rule))
      if (!this.checked.has(rule) && live.length) {
        this.checked.add(rule)
        const key = (q: Quad) => quadKey(q)
        const differs = live.find((focus) => {
          const mine = new Set(m.quads(focus).map(key))
          const theirs = this.evaluateOne(rule, focus).map(key)
          return theirs.length !== mine.size || theirs.some((k) => !mine.has(k))
        })
        if (differs) {
          warn(`<${rule.iri}>'s view differs from its evaluation for <${differs}> (it reads what views cannot see, a projection's derived graph): evaluated as usual`)
          m.stop(), m.dispose(), this.maintained.delete(rule)
          // Evaluated from now on: activate would maintain it again (and, checked, never check it).
          this.rejected.add(rule)
          this.activate(this.rules)
          this.reindex()
          for (const focus of foci) this.commit(rule, focus, this.isInstance(focus, rule) && this.linked(rule, focus) ? this.evaluateOne(rule, focus) : [])
          return
        }
      }
      for (const focus of foci) this.commit(rule, focus, this.isInstance(focus, rule) ? m.quads(focus) : [])
      this.stats.maintained = (this.stats.maintained ?? 0) + live.length
      return
    }
    // Several foci of an attributable SPARQL rule: one query, restricted to them (VALUES).
    if (rule.kind === 'sparql' && rule.bulk && foci.size >= this.bulkThreshold) {
      const live = [...foci].filter((focus) => this.isInstance(focus, rule))
      let groups: Map<string, Quad[]>
      try {
        groups = live.length ? this.bulk(rule, live) : new Map<string, Quad[]>()
      } catch (e) {
        // The store's deadline interrupted the query: the whole batch waits, uncommitted.
        if (wd && interruption(e)) return { foci: new Set(foci), interrupted: true }
        throw e
      }
      this.stats.ruleRuns += live.length
      for (const focus of foci) this.commit(rule, focus, this.isInstance(focus, rule) ? (groups.get(focus) ?? []) : [])
      if (wd) wd.evaluated(live.length, this.counts(rule))
      return
    }
    // Several members of a focus of a member-wise rule whose output is minted under its member: one query per focus.
    if (rule.kind === 'sparql' && rule.bulkMembers && foci.size >= this.bulkThreshold) {
      const live = [...foci].filter((key) => memberOf(key) !== undefined && this.isInstance(key, rule) && this.linked(rule, key))
      let groups: Map<string, Quad[]>
      try {
        groups = live.length ? this.bulkMembers(rule, live) : new Map<string, Quad[]>()
      } catch (e) {
        if (wd && interruption(e)) return { foci: new Set(foci), interrupted: true }
        throw e
      }
      this.stats.ruleRuns += live.length
      const evaluated = new Set(live)
      for (const key of foci) this.commit(rule, key, evaluated.has(key) ? (groups.get(key) ?? []) : [])
      if (wd) wd.evaluated(live.length, this.counts(rule))
      return
    }
    if (!wd) {
      for (const focus of foci) this.commit(rule, focus, this.isInstance(focus, rule) && this.linked(rule, focus) ? this.evaluateOne(rule, focus) : [])
      return
    }
    // Watched: every few evaluations the clock is read; over budget, the rest of the foci wait.
    let left: Leftover | undefined
    for (const focus of foci) {
      if (left) {
        left.foci.add(focus)
        continue
      }
      wd.focus = focus
      let quads: Quad[]
      try {
        quads = this.isInstance(focus, rule) && this.linked(rule, focus) ? this.evaluateOne(rule, focus) : []
      } catch (e) {
        // A query the store's deadline stopped (in a SPARQL rule, or one a function rule ran).
        if (!interruption(e)) throw e
        left = { foci: new Set([focus]), interrupted: true }
        continue
      }
      this.commit(rule, focus, quads)
      if (wd.check(this.counts(rule)) || this.overOutput(wd)) left = { foci: new Set(), interrupted: false }
    }
    return left?.foci.size ? left : undefined
  }

  /** Withdraw an input-only pair whose owner left the input: its output, reads, follows, member registration and parked work. */
  private withdrawInputPair(rule: Rule, key: string) {
    if (this.outputs.get(rule)?.has(key)) this.commit(rule, key, [])
    this.forgetReads(rule, key)
    this.forgetFollowing(rule, key)
    if (rule.forEach && rule.kind === 'sparql' && memberOf(key) !== undefined) this.trackMember(rule, key, false)
    this.deferred.delete(rule, key)
    this.syncInputPair(rule, key)
  }

  private evaluateOne(rule: Rule, focus: string): Quad[] {
    this.stats.ruleRuns++
    if (rule.kind === 'function') {
      this.stats.fnCalls++
      const trace = new Map<string, Set<string>>()
      const reads: ReadPattern[] = []
      this.ctx.trace = trace
      this.ctx.queryReads = reads
      this.ctx.opaque = false
      let done = false
      try {
        const f = this.store.factory
        const member = memberOf(focus)
        const out = this.functions[rule.fn!]!(this.ctx, f.namedNode(focusOf(focus)), member === undefined ? undefined : f.namedNode(member))
        done = true
        return out
      } finally {
        const traced = done && !this.ctx.opaque
        this.ctx.trace = this.ctx.queryReads = this.ctx.opaque = undefined
        this.recordReads(rule, focus, trace, traced)
        if (reads.length || this.queryFollowers.has(rule)) this.recordFollowing(rule, focus, reads)
      }
    }
    this.stats.queries++
    const member = memberOf(focus)
    if (member !== undefined) return this.queryMembers(rule, focusOf(focus), [member])
    return this.queryOne(rule, focus)
  }

  /** Drop a (rule, focus) pair's traced reads. */
  private forgetReads(rule: Rule, focus: string) {
    const byFocus = this.readsOf.get(rule)
    for (const subject of byFocus?.get(focus) ?? []) {
      const byRule = this.readers.get(subject)
      const foci = byRule?.get(rule)
      if (!foci) continue
      foci.delete(focus)
      if (!foci.size) byRule!.delete(rule)
      if (!byRule!.size) this.readers.delete(subject)
    }
    byFocus?.delete(focus)
    this.traced.get(rule)?.delete(focus)
  }

  /** Replace a (rule, focus) pair's traced reads (`traced`: all it read). */
  private recordReads(rule: Rule, focus: string, trace: Map<string, Set<string>>, traced: boolean) {
    this.forgetReads(rule, focus)
    if (traced) {
      let pairs = this.traced.get(rule)
      if (!pairs) this.traced.set(rule, (pairs = new Set()))
      pairs.add(focus)
    }
    let byFocus = this.readsOf.get(rule)
    if (!byFocus) this.readsOf.set(rule, (byFocus = new Map()))
    trace.delete(focusOf(focus)) // the focus's own triples are covered by its self-watch
    if (!trace.size) return
    byFocus.set(focus, [...trace.keys()])
    for (const [subject, preds] of trace) {
      let byRule = this.readers.get(subject)
      if (!byRule) this.readers.set(subject, (byRule = new Map()))
      let foci = byRule.get(rule)
      if (!foci) byRule.set(rule, (foci = new Map()))
      foci.set(focus, preds)
    }
  }

  /** Whether a node has at least one of the properties (in any graph the rules read). */
  private hasAny(focus: string, properties: string[]): boolean {
    const f = this.store.factory
    const s = f.namedNode(focus)
    return properties.some((p) => this.holds(s, f.namedNode(p), null, this.graphKeys))
  }

  private bulk(rule: Rule, foci: string[]): Map<string, Quad[]> {
    this.stats.bulkQueries++
    const groups = new Map<string, Quad[]>()
    // A focus minted under another of the batch goes alone: a triple about it could be its own or the outer focus's.
    const batch = new Set(foci)
    const nested = foci.filter((focus) => owningFocus(focus) !== focus && mintedUnder(owningFocus(focus), batch) !== undefined)
    for (const focus of nested) {
      batch.delete(focus)
      this.stats.queries++
      groups.set(focus, this.queryOne(rule, focus))
    }
    for (const q of this.queryMany(rule, [...batch])) {
      const focus = mintedUnder(q.subject.value, batch)
      if (focus === undefined) continue
      let g = groups.get(focus)
      if (!g) groups.set(focus, (g = []))
      g.push(q)
    }
    return groups
  }

  /**
   * A member-wise rule's pairs (Rule.bulkMembers), by focus: one query each, its members restricted by
   * VALUES. What it writes is minted under the focus, each node naming its member (`?node ?p $member`):
   * a node goes to the member it names. Output that names none, or several, is not attributable: those
   * pairs are evaluated one by one.
   */
  private bulkMembers(rule: Rule, keys: string[]): Map<string, Quad[]> {
    this.stats.bulkQueries++
    const groups = new Map<string, Quad[]>()
    const byFocus = new Map<string, Set<string>>()
    for (const key of keys) {
      const focus = focusOf(key)
      let members = byFocus.get(focus)
      if (!members) byFocus.set(focus, (members = new Set()))
      members.add(memberOf(key)!)
    }
    for (const [focus, members] of byFocus) {
      this.stats.queries++
      const out = this.queryMembers(rule, focus, [...members])
      const named = new Map<string, string | null>()
      for (const q of out) {
        if (q.object.termType !== 'NamedNode' || !members.has(q.object.value)) continue
        const was = named.get(q.subject.value)
        named.set(q.subject.value, was === undefined || was === q.object.value ? q.object.value : null)
      }
      if (out.some((q) => !named.get(q.subject.value))) {
        for (const m of members) groups.set(focus + SEP + m, this.evaluateOne(rule, focus + SEP + m))
        continue
      }
      for (const q of out) {
        const key = focus + SEP + named.get(q.subject.value)!
        let g = groups.get(key)
        if (!g) groups.set(key, (g = []))
        g.push(q)
      }
    }
    return groups
  }

  /**
   * A member-wise rule's pairs of one focus: the focus is written in place of $this, the members are
   * bound to ?__member (MEMBER_VARIABLE, never a rule's own ?member). With prepared queries (constructFor) the text is one per (rule, focus), however
   * many members it has and however often they change. Otherwise one member is written in place of
   * $member and several are spliced in as VALUES (Oxigraph plans a lone member as VALUES badly: a
   * hundred times slower on l10n:Terms).
   */
  private queryMembers(rule: Rule, focus: string, members: string[]): Quad[] {
    const text = rule.queryParts!.join('<' + focus + '>')
    if (!this.store.constructFor && members.length === 1) return this.construct(rule, bindMember(text).replaceAll('?' + MEMBER_VARIABLE, '<' + members[0] + '>'))
    const query = bindMember(text)
    if (this.store.constructFor) {
      const f = this.store.factory
      try {
        return this.store.constructFor(query, MEMBER_VARIABLE, members.map((m) => f.namedNode(m)), this.graphs)
      } catch (e) {
        throw ruleError(rule, e, this.store, query)
      }
    }
    const template = query.search(/CONSTRUCT\s*\{/i)
    const where = query.slice(template).search(/WHERE\s*\{/i)
    const at = template + where + query.slice(template + where).indexOf('{') + 1
    return this.construct(rule, `${query.slice(0, at)} VALUES ?${MEMBER_VARIABLE} { ${members.map((m) => `<${m}>`).join(' ')} } ${query.slice(at)}`)
  }

  private queryOne(rule: Rule, focus: string): Quad[] {
    if (this.store.constructFor) return this.constructFor(rule, [focus])
    return this.construct(rule, rule.queryParts!.join('<' + focus + '>'))
  }

  private queryMany(rule: Rule, foci: string[]): Quad[] {
    if (this.store.constructFor) return this.constructFor(rule, foci)
    // Restrict ?this to the dirty foci, at the start of the WHERE clause.
    const query = rule.queryParts!.join('?this')
    const template = query.search(/CONSTRUCT\s*\{/i)
    const where = query.slice(template).search(/WHERE\s*\{/i)
    const at = where < 0 ? -1 : template + where + query.slice(template + where).indexOf('{') + 1
    const restricted = at < 0 ? query : `${query.slice(0, at)} VALUES ?this { ${foci.map((x) => `<${x}>`).join(' ')} } ${query.slice(at)}`
    return this.construct(rule, restricted)
  }

  private constructFor(rule: Rule, foci: string[]): Quad[] {
    const f = this.store.factory
    try {
      return this.store.constructFor!(rule.queryParts!.join('?this'), 'this', foci.map((x) => f.namedNode(x)), this.graphs)
    } catch (e) {
      throw ruleError(rule, e, this.store, rule.queryParts!.join('?this'))
    }
  }

  private construct(rule: Rule, query: string): Quad[] {
    try {
      return this.store.construct(query, this.graphs)
    } catch (e) {
      throw ruleError(rule, e, this.store, query)
    }
  }

  /** Whether the store has a statement about (or pointing at) a blank node. */
  private inStore(b: Quad["object"]): boolean {
    return this.store.match(b, null, null).length > 0 || this.store.match(null, null, b).length > 0
  }

  private commit(rule: Rule, focus: string, quads: Quad[]) {
    for (const l of this.evaluationListeners) l(rule.slot, focus)
    let counts = this.evaluations.get(rule)
    if (!counts) this.evaluations.set(rule, (counts = new Map()))
    const n = (counts.get(focus) ?? 0) + 1
    counts.set(focus, n)
    if (n > 100) throw new Error(`Rule <${rule.iri}> does not settle for <${focus}>: its output keeps invalidating itself`)
    let byFocus = this.outputs.get(rule)
    if (!byFocus) this.outputs.set(rule, (byFocus = new Map()))
    const prev = byFocus.get(focus)
    const fresh: Quad[] = []
    const f = this.store.factory
    for (const q of quads) {
      // A rule mints IRIs, never blank nodes. It may point at a blank node the data already has (an
      // RDF editor's row naming the nested resource it shows): as an object, and only one the store
      // holds, so a fresh blank node from a CONSTRUCT template is still refused.
      if (q.subject.termType === 'BlankNode' || (q.object.termType === 'BlankNode' && !this.inStore(q.object))) {
        throw new Error(`Rule <${rule.iri}> emitted a blank node for <${focus}>; mint IRIs instead`)
      }
      fresh.push(q)
    }
    if (this.provenance && fresh.length) fresh.push(...this.provenanceOf(rule, focus, quads))
    // What the pair keeps of its last output, and what it adds: released first, then retained.
    const had = prev && new Set(prev)
    const kept = new Set<Ref>()
    const adds: [number, Quad][] = []
    for (const q of fresh) {
      const h = quadHash(q)
      const ref = had && this.findRef(h, q)
      if (ref && had.has(ref)) kept.add(ref)
      else adds.push([h, q])
    }
    // What the pair holds as it goes: a reference leaves it before it is released and joins it as soon
    // as it is retained, so whatever a release or retain throws (propagate: a stratification
    // violation), the pair's recorded output is what it holds, and nothing is released twice or kept
    // for good.
    const holds = new Set(prev)
    this.committing = { rule, focus }
    try {
      if (prev) for (const ref of prev) if (!kept.has(ref)) holds.delete(ref), this.release(ref)
      for (const [h, q] of adds) {
        const found = this.findRef(h, q)
        // (The same triple twice in one output counts once.)
        if (found && holds.has(found)) continue
        this.retain(q, h, found, holds)
      }
    } finally {
      this.committing = undefined
      this.record(rule, focus, byFocus, prev, [...holds])
    }
  }

  /** A pair's output after a commit (or what it holds when the commit threw), and what follows from it. */
  private record(rule: Rule, focus: string, byFocus: Map<string, Ref[]>, prev: readonly Ref[] | undefined, next: Ref[]) {
    this.indexKeepers(rule, focus, prev, next)
    if (next.length) byFocus.set(focus, next)
    else {
      byFocus.delete(focus)
      // A pair with nothing to show no longer needs to hear about what it read,
      // unless it is still an instance (its next input may produce output).
      if (!this.isInstance(focus, rule) || !this.linked(rule, focus)) this.forgetReads(rule, focus), this.forgetFollowing(rule, focus)
    }
    if (rule.forEach && rule.kind === 'sparql' && memberOf(focus) !== undefined) this.trackMember(rule, focus, this.isInstance(focus, rule) && this.linked(rule, focus))
    if (rule.forEach && memberOf(focus) !== undefined) {
      let byOwner = this.memberKeys.get(rule)
      if (!byOwner) this.memberKeys.set(rule, (byOwner = new Map()))
      const owner = focusOf(focus)
      let keys = byOwner.get(owner)
      if (next.length) {
        if (!keys) byOwner.set(owner, (keys = new Set()))
        keys.add(focus)
      } else if (keys) {
        keys.delete(focus)
        if (!keys.size) byOwner.delete(owner)
      }
    }
    if (rule.inputOnly) this.syncInputPair(rule, focus)
  }

  /** Back along a path's steps, from the nodes at its end to the nodes at its start. */
  /**
   * Back along the steps to the nodes they start from; `removed`, a triple just removed, is walked as if still there.
   * `memo` keeps the store's answers to the steps against a predicate, for walks made while the store stays as it is.
   */
  private walkBack(nodes: Set<string>, steps: string[], removed?: Quad, memo?: Map<string, string[]>): Set<string> {
    const f = this.store.factory
    for (let i = steps.length - 1; i >= 0 && nodes.size; i--) {
      const step = steps[i]!
      if (step.startsWith('*')) {
        nodes = this.backClosure(nodes, step.slice(1))
        continue
      }
      const next = new Set<string>()
      if (step.startsWith('^')) {
        // Against p: back is forward, to what the node is p of.
        const p = f.namedNode(step.slice(1))
        for (const n of nodes) {
          // (A list cell on the way is a blank node, never the subject of a named step.)
          if (!IRI_LIKE.test(n)) continue
          const key = n + SEP + p.value
          let objects = memo?.get(key)
          if (!objects) {
            objects = this.matchAll(f.namedNode(n), p, null).flatMap((q) => (q.object.termType === 'NamedNode' ? [q.object.value] : []))
            memo?.set(key, objects)
          }
          for (const o of objects) next.add(o)
          // A link that is going away still led here: what it linked to read it.
          if (removed && removed.subject.value === n && removed.predicate.value === p.value && removed.object.termType === 'NamedNode') next.add(removed.object.value)
        }
      } else for (const n of nodes) for (const x of small.members(small.get(this.links.get(n), step))) next.add(x)
      nodes = next
    }
    return nodes
  }

  /** The nodes, and every node linking to one of them by any number of `p` steps. */
  private backClosure(nodes: Iterable<string>, p: string): Set<string> {
    const out = new Set(nodes)
    const todo = [...out]
    while (todo.length) for (const x of small.members(small.get(this.links.get(todo.pop()!), p))) if (!out.has(x)) out.add(x), todo.push(x)
    return out
  }

  /** The keys of a triple's two step counts: its subject's along p, its object's along ^p. */
  private stepKeys(q: Quad): [string, string] {
    return [termKey(q.subject) + SEP + q.predicate.value, termKey(q.object) + SEP + '^' + q.predicate.value]
  }

  /** A change heard: the step counts it touches, if they are kept. */
  private countStep(q: Quad, sign: 1 | -1) {
    if (!this.graphKeys.has(q.graph.value)) return
    const pending = this.flight?.pending
    for (const k of this.stepKeys(q)) {
      if (pending?.has(k)) {
        const left = pending.get(k)! - sign
        if (left) pending.set(k, left)
        else pending.delete(k)
      }
      const n = this.stepCounts.get(k)
      if (n === undefined) continue
      if (n + sign > 0) this.stepCounts.set(k, n + sign)
      else this.stepCounts.delete(k)
    }
  }

  /** How many nodes one step (`p` or `^p`) leads to from a node, in this projection's graphs (stepCounts). */
  private stepCount(n: Term, step: string): number {
    if (n.termType === 'Literal' && !step.startsWith('^')) return 0
    const k = termKey(n) + SEP + step
    const kept = this.stepCounts.get(k)
    if (kept !== undefined) return kept
    const back = step.startsWith('^')
    const p = this.store.factory.namedNode(back ? step.slice(1) : step)
    let count = this.graphs.reduce((sum, g) => sum + (back ? this.store.match(null, p, n as never, g) : this.store.match(n as never, p, null, g)).length, 0)
    // In a delta's propagation the store holds changes the counts hear later: they are left out.
    const flight = this.flight
    if (flight) {
      if (!flight.pending) {
        flight.pending = new Map()
        const unheard = (q: Quad, sign: number) => {
          if (!this.graphKeys.has(q.graph.value)) return
          for (const key of this.stepKeys(q)) flight.pending!.set(key, (flight.pending!.get(key) ?? 0) + sign)
        }
        for (const q of flight.delta.remove.slice(flight.removed)) unheard(q, -1)
        for (const q of flight.delta.add.slice(flight.added)) unheard(q, 1)
      }
      count -= flight.pending.get(k) ?? 0
    }
    if (count > 0) this.stepCounts.set(k, count)
    return count
  }

  /** The nodes one step leads to from these (`p`: their objects of p; `^p`: the subjects whose p they are). */
  private stepFrom(nodes: Term[], step: string): Term[] {
    const back = step.startsWith('^')
    const p = this.store.factory.namedNode(back ? step.slice(1) : step)
    return nodes.flatMap((n) => this.graphs.flatMap((g) => (back ? this.store.match(null, p, n as never, g).map((q) => q.subject) : n.termType === 'Literal' ? [] : this.store.match(n as never, p, null, g).map((q) => q.object))))
  }

  /**
   * Whether the predicate is reached from the focus along one of these paths (Rule.watchesVia; a
   * step "^p" goes against p, a step "?p" keeps the nodes that have p). Walked from the focus while
   * the steps lead to a few nodes; past a step to many (a board's cards), the rest of the path is
   * walked back from the predicate (as namers does) to meet the nodes reached so far (#651).
   */
  private names(focus: string, via: string[][], predicate: string): boolean {
    const f = this.store.factory
    return via.some((path) => {
      let nodes: Term[] = [f.namedNode(focus)]
      for (let i = 0; i < path.length && nodes.length; i++) {
        const step = path[i]!
        if (step.startsWith('?')) {
          nodes = nodes.filter((n) => this.stepCount(n, step.slice(1)) > 0)
          continue
        }
        if (nodes.reduce((sum, n) => sum + this.stepCount(n, step), 0) > WIDE_STEP) {
          const reached = new Set(nodes.map((n) => termKey(n)))
          return this.walkedBack(path.slice(i), predicate).some((n) => reached.has(termKey(n)))
        }
        nodes = this.stepFrom(nodes, step)
      }
      return nodes.some((n) => n.termType === 'NamedNode' && n.value === predicate)
    })
  }

  /**
   * The nodes that name the predicate along one of these paths (as `names` asks of one node): walked
   * back from the predicate, so it costs the nodes that name it, not every node that might.
   */
  private namers(via: string[][], predicate: string): Set<string> {
    const out = new Set<string>()
    for (const path of via) for (const n of this.walkedBack(path, predicate)) if (n.termType === 'NamedNode') out.add(n.value)
    return out
  }

  /** The nodes from which a path leads to the predicate, walked back from it. */
  private walkedBack(path: string[], predicate: string): Term[] {
    let nodes: Term[] = [this.store.factory.namedNode(predicate)]
    for (let i = path.length - 1; i >= 0 && nodes.length; i--) {
      const step = path[i]!
      if (step.startsWith('?')) {
        nodes = nodes.filter((n) => this.stepCount(n, step.slice(1)) > 0)
        continue
      }
      // Back along a step: to what has it (p), or to what it is had by (^p).
      nodes = this.stepFrom(nodes, step.startsWith('^') ? step.slice(1) : '^' + step)
    }
    return nodes
  }

  /** Whether the predicate has one of these properties (Rule.watchesMarked). */
  private marked(predicate: string, by: string[]): boolean {
    const f = this.store.factory
    const p = f.namedNode(predicate)
    return by.some((m) => this.graphs.some((g) => this.store.match(p, f.namedNode(m), null, g).length > 0))
  }

  /** Whether a member-wise SPARQL pair reads this predicate of its member (sem:memberWatches). */
  private memberWatched(rule: Rule, key: string, predicate: string): boolean {
    const w = rule.memberWatches
    if (!w || w.predicates.has(predicate)) return true
    return this.names(focusOf(key), w.via.map((p) => [p]), predicate)
  }

  /** Register (or drop) a member-wise SPARQL pair as a reader of its member. */
  private trackMember(rule: Rule, key: string, on: boolean) {
    const member = memberOf(key)!
    let byRule = this.memberReaders.get(member)
    if (on) {
      if (!byRule) this.memberReaders.set(member, (byRule = new Map()))
      let keys = byRule.get(rule)
      if (!keys) byRule.set(rule, (keys = new Set()))
      keys.add(key)
      return
    }
    const keys = byRule?.get(rule)
    if (!keys) return
    keys.delete(key)
    if (!keys.size) byRule!.delete(rule)
    if (!byRule!.size) this.memberReaders.delete(member)
  }

  /**
   * The rules that wrote something for a component, and how many triples each: what made it, and
   * which layers added to it. For a tool: it reads what the engine holds and records nothing.
   */
  madeBy(focus: string): { rule: Rule; triples: number }[] {
    const out: { rule: Rule; triples: number }[] = []
    for (const [rule, byKey] of this.outputs) {
      let triples = byKey.get(focus)?.length ?? 0
      // A member-wise rule holds a pair per member, each owned by the focus.
      if (rule.forEach) for (const [key, refs] of byKey) if (key !== focus && focusOf(key) === focus) triples += refs.length
      if (triples) out.push({ rule, triples })
    }
    return out.sort((a, b) => a.rule.stratum - b.rule.stratum || (a.rule.iri < b.rule.iri ? -1 : 1))
  }

  /** The layers this projection's rules come from, and whether each is on (reconfigure turns them). */
  layers(): Map<string, boolean> {
    return new Map([...new Set(this.allRules.flatMap((r) => r.layer ?? []))].sort().map((l) => [l, this.selection.layers.has(l)]))
  }

  /**
   * Start recording provenance now: what was derived so far gets its PROV-O, as if it had been
   * recorded from the start (each output's activity, from the output it has), and so does all
   * that follows. Called by an engine whose provenance is 'onDemand'; inside or outside a run.
   */
  recordProvenance(): void {
    if (this.provenance) return
    this.provenance = true
    const outside = this.current === -Infinity
    for (const [rule, byFocus] of this.outputs) {
      for (const [focus, next] of byFocus) {
        const quads = next.map((r) => this.quadOf(r))
        this.committing = { rule, focus }
        try {
          const has = new Set(next)
          for (const p of this.provenanceOf(rule, focus, quads)) {
            const h = quadHash(p)
            const found = this.findRef(h, p)
            if (found && has.has(found)) continue
            const ref = this.retain(p, h, found)
            has.add(ref)
            next.push(ref)
          }
        } finally {
          this.committing = undefined
        }
      }
    }
    if (outside) this.run()
  }

  /** At the end of a run: start recording provenance, if a rule that reads it ran. */
  private provenanceIfWanted() {
    if (this.provenanceWanted === undefined || this.provenance) return
    this.recordProvenance()
  }

  /**
   * PROV-O for one (rule, focus) evaluation: an activity that used the focus
   * and the nodes the rule follows, carried out by this projection with the
   * rule as its plan. Nodes the output types were generated by the activity;
   * other nodes it wrote to (decorations) were influenced by it.
   */
  private provenanceOf(rule: Rule, focus: string, quads: Quad[]): Quad[] {
    const f = this.store.factory
    const nn = (iri: string) => f.namedNode(iri)
    const g = this.graph
    const local = rule.iri.slice(Math.max(rule.iri.lastIndexOf('#'), rule.iri.lastIndexOf('/')) + 1)
    const member = memberOf(focus)
    focus = focusOf(focus)
    const activity = nn(mint(focus, 'prov-' + encodeURIComponent(local) + (member === undefined ? '' : '-' + encodeURIComponent(member))))
    const association = nn(activity.value + '-association')
    const out = [
      f.quad(activity, nn(RDF_TYPE), nn(PROV.Activity), g),
      f.quad(activity, nn(PROV.wasAssociatedWith), this.agent, g),
      f.quad(this.agent, nn(RDF_TYPE), nn(PROV.SoftwareAgent), g),
      f.quad(activity, nn(PROV.qualifiedAssociation), association, g),
      f.quad(association, nn(RDF_TYPE), nn(PROV.Association), g),
      f.quad(association, nn(PROV.agent), this.agent, g),
      f.quad(association, nn(PROV.hadPlan), nn(rule.iri), g),
      f.quad(activity, nn(PROV.used), nn(focus), g),
      ...(member === undefined ? [] : [f.quad(activity, nn(PROV.used), nn(member), g)]),
    ]
    for (const p of rule.follows) {
      // A predicate with many values (a board's cards): the focus, which it used, stands for them; listing
      // them would read them all on every run (#651).
      if (this.stepCount(nn(focus), p) > LISTED_FOLLOWS) continue
      for (const q of this.store.match(nn(focus), nn(p), null)) if (q.object.termType === 'NamedNode') out.push(f.quad(activity, nn(PROV.used), q.object, g))
    }
    // Text nodes and attribute occurrences are covered by their element's provenance.
    const generated = new Set<string>()
    const minor = new Set<string>()
    for (const q of quads) {
      if (q.predicate.value !== RDF_TYPE || q.subject.value === focus) continue
      if (q.object.value === H.Text || q.object.value === H.Attribute) minor.add(q.subject.value)
      else generated.add(q.subject.value)
    }
    const touched = new Set(quads.map((q) => q.subject.value).filter((s) => !minor.has(s)))
    for (const s of touched) {
      if (s === focus) continue
      out.push(f.quad(nn(s), nn(generated.has(s) ? PROV.wasGeneratedBy : PROV.wasInfluencedBy), activity, g))
    }
    return out
  }

  /** A rule that produced a term which has gone: reported once a term, never repaired. A lookup per triple, and none while nothing has retired. */
  private reportRetired(q: Quad) {
    this.retired ??= readRetired(this.store)
    if (!this.retired.terms.size) return
    const term = retiredIn(q, this.retired)
    if (!term || this.retiredReported.has(term)) return
    this.retiredReported.add(term)
    console.warn(`[semblance] A rule produced ${term}, which has gone${this.retired.renames.has(term) ? `: it is now ${this.retired.renames.get(term)}` : ''}. semblance migrate moves the source.`)
  }

  /** The entry of a derived triple, if the engine holds it. */
  private findRef(h: number, q: Quad): Ref | undefined {
    const e = this.refs.get(h)
    if (!e) return undefined
    if (!Array.isArray(e)) return sameTriple(e, q) ? e : undefined
    for (const r of e) if (sameTriple(r, q)) return r
    return undefined
  }

  /** One more pair derives this triple: its entry (`found`, when known), else it goes into the store. */
  private retain(q: Quad, h = quadHash(q), found = this.findRef(h, q), into?: Set<Ref>): Ref {
    if (found) return found.n++, into?.add(found), found
    const f = this.store.factory
    const stored = q.graph.equals(this.graph) ? q : f.quad(q.subject, q.predicate, q.object, this.graph)
    this.reportRetired(q)
    this.store.add(stored)
    const ref = new Ref(stored.subject, stored.predicate, stored.object, h)
    const e = this.refs.get(h)
    if (!e) this.refs.set(h, ref)
    else if (Array.isArray(e)) e.push(ref)
    else this.refs.set(h, [e, ref])
    this.refCount++
    this.stats.derivedAdded++
    const key = quadKey(stored)
    if (!this.pending.remove.delete(key)) this.pending.add.set(key, stored)
    // (Held before it propagates, which may throw.)
    into?.add(ref)
    this.propagate(stored, 1)
    return ref
  }

  /** One pair fewer derives this triple: with the last, it leaves the store. */
  private release(ref: Ref) {
    if (--ref.n) return
    const q = this.quadOf(ref)
    this.store.delete(q)
    const e = this.refs.get(ref.h)
    if (Array.isArray(e)) {
      e.splice(e.indexOf(ref), 1)
      if (e.length === 1) this.refs.set(ref.h, e[0]!)
    } else this.refs.delete(ref.h)
    this.refCount--
    this.stats.derivedRemoved++
    const key = quadKey(q)
    if (!this.pending.add.delete(key)) this.pending.remove.set(key, q)
    this.propagate(q, -1)
  }

  /** A derived triple as a quad in this engine's graph. */
  private quadOf(ref: Ref): Quad {
    return this.store.factory.quad(ref.subject, ref.predicate, ref.object, this.graph)
  }

}

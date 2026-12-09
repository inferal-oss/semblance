// The one host adapter for every engine build (see ../ABI.md): strings in and
// out of linear memory, errors to exceptions, results copied out as ids.

import { intlImport, MATH_OPS } from './intl.ts'

export const ABI_VERSION = 4

export enum Kind {
  Free = 0,
  Iri = 1,
  BlankNode = 2,
  Literal = 3,
  Triple = 4,
  DefaultGraph = 5,
}

export enum Format {
  NTriples = 1,
  NQuads = 2,
  Turtle = 3,
  TriG = 4,
  /** A whole Jelly-RDF stream (delimited, or one bare frame): bytes, through `loadBytes`. */
  Jelly = 5,
}

/** Jelly stream options for a writer (ABI.md "Jelly"). */
export interface JellyOptions {
  /** 1 triples, 2 quads. */
  physical: 1 | 2
  /** 0 FLAT, 1 MESSAGES. */
  streamType?: 0 | 1
  /** 0 unspecified, 1 RDF 1.1, 2 RDF 1.2 basic, 3 RDF 1.2. */
  rdfVersion?: 0 | 1 | 2 | 3
  maxNames?: number
  maxPrefixes?: number
  maxDatatypes?: number
  /** Statements per frame (default 4,096). */
  frameRows?: number
}

/** The writer's defaults: the lookups `src/jelly/encode.ts` uses (WRITER_DEFAULTS). */
export const JELLY_DEFAULTS = { maxNames: 4096, maxPrefixes: 1024, maxDatatypes: 32, frameRows: 4096 }

export enum Form {
  Select = 1,
  Construct = 2,
  Ask = 3,
  Describe = 4,
}

export const DEFAULT_GRAPH = 1
export type Direction = 0 | 1 | 2

interface Exports {
  memory: WebAssembly.Memory
  abi_version(): number
  input(len: number): number
  result_ptr(): number
  error_ptr(): number
  error_len(): number
  intern_iri(len: number): number
  intern_bnode(len: number): number
  fresh_bnode(): number
  intern_literal(len: number, datatype: number): number
  intern_lang_literal(len: number, langLen: number, dir: number): number
  intern_triple(s: number, p: number, o: number): number
  lookup_iri(len: number): number
  lookup_bnode(len: number): number
  lookup_literal(len: number, datatype: number): number
  lookup_lang_literal(len: number, langLen: number, dir: number): number
  lookup_triple(s: number, p: number, o: number): number
  term_kind(id: number): number
  term_value_ptr(id: number): number
  term_value_len(id: number): number
  term_datatype(id: number): number
  term_lang_ptr(id: number): number
  term_lang_len(id: number): number
  term_direction(id: number): number
  triple_subject(id: number): number
  triple_predicate(id: number): number
  triple_object(id: number): number
  term_count(): number
  add(s: number, p: number, o: number, g: number): number
  remove(s: number, p: number, o: number, g: number): number
  has(s: number, p: number, o: number, g: number): number
  match(s: number, p: number, o: number, g: number): number
  match_batch(n: number): number
  apply(removes: number, adds: number): number
  quad_count(): number
  load(format: number, textLen: number, baseLen: number, graph: number): number
  collect(): number
  prepare(textLen: number, baseLen: number): number
  query_form(h: number): number
  query_var_count(h: number): number
  query_var_ptr(h: number, i: number): number
  query_var_len(h: number, i: number): number
  bind(h: number, nameLen: number, id: number): number
  bind_values(h: number, count: number, nameLen: number): number
  run(h: number, graphs: number): number
  set_deadline?(atMs: number): void
  set_fuel?(steps: number): void
  release(h: number): number
  parse_update(textLen: number, baseLen: number): number
  update(textLen: number, baseLen: number): number
  /** Optional: the SPARQL extension groups implemented, a bit set (EXTENSIONS.md). */
  extensions?(): number
  /** Optional (compiled queries): module bytes for query h, at result_ptr(). */
  compile?(h: number): number
  jelly_reader(graph: number): number
  jelly_frame(h: number, len: number, mode: number): number
  jelly_ends(h: number): number
  jelly_finish(h: number): number
  jelly_writer(physical: number, streamType: number, rdfVersion: number, maxNames: number, maxPrefixes: number, maxDatatypes: number, frameRows: number): number
  jelly_write(h: number, count: number): number
  jelly_message(h: number): number
  jelly_flush(h: number): number
  jelly_release(h: number): void
  /** Optional (fetching): requests for SERVICE results and LOADed documents, and their answers. */
  fetch_count?(): number
  fetch_request?(i: number): number
  fetch_text_ptr?(i: number): number
  fetch_text_len?(i: number): number
  fetch_var_ptr?(i: number, j: number): number
  fetch_var_len?(i: number, j: number): number
  fetch_answer?(i: number, n: number): number
  fetch_fail?(i: number, len: number): number
  fetch_clear?(): number
}

/** A request a run made for something from elsewhere (ABI.md, "Optional: fetching"). */
export interface FetchRequest {
  index: number
  state: FetchState
  kind: FetchKind
  /** The endpoint's or the document's IRI id. */
  target: number
  /** The last run or update waited on it. */
  asked: boolean
  /** SERVICE: the query to send (VALUES not yet added). */
  text: string
  /** SERVICE: the pattern's in-scope variables, the columns of rows and answers. */
  vars: string[]
  /** `count` binding rows of `vars.length` ids each (0: not sent); they bind the same positions. */
  rows: Uint32Array
  count: number
}

export enum FetchState {
  Waiting = 0,
  Answered = 1,
  Failed = 2,
}

export enum FetchKind {
  Service = 1,
  Load = 2,
}

/** A compiled query module's instance (see ABI.md, "Optional: compiled queries"). */
interface CompiledExports {
  run(graphs: number): number
}

/** Counters for compiled queries, per engine instance. */
export interface CompileStats {
  compiled: number
  /** Queries the compiler declined, by reason. */
  declined: Map<string, number>
  /** Milliseconds spent in the engine's `compile` (emitting bytes) and in `WebAssembly.Module`. */
  emitMs: number
  wasmMs: number
  bytes: number
  compiledRuns: number
  interpretedRuns: number
  /** Idle-time compilation (Engine.compileIdle): modules compiled, milliseconds spent, and modules dropped because they ran slower than the interpreter. */
  idleCompiled: number
  idleMs: number
  reverted: number
  /** Compiled runs that failed and ran again interpreted (the module is then dropped). */
  fallbacks: number
}

/** A prepared query's runs with one set of variables bound, as idle-time compilation sees them. */
export interface Profile {
  query: Query
  shape: string
  /** Interpreted runs, their milliseconds and binding combinations (one run of a query bound to n values is n). */
  runs: number
  ms: number
  combos: number
  /** Compiled runs (after it compiled in idle time); the milliseconds and combinations of all but the first. */
  compiledRuns: number
  compiledMs: number
  compiledCombos: number
  /** A value of each bound variable, and the graphs, from its latest interpreted run. */
  sample?: Map<string, number>
  graphs?: number[]
}

/** Idle-time compilation: what one idle slice may do, and what compiling is assumed to save before it is measured. */
export const IDLE_COMPILE = {
  /** Modules compiled per idle slice, at most. */
  perSlice: 16,
  /** Modules held, at most (the store adapter keeps 512 prepared queries). */
  maxModules: 512,
  /** Fraction of a run's time compiling saves, until compiled runs measure it (compiled.md: WAT 1.8x, Rust 3.9x). */
  saving: 0.4,
  /** Milliseconds a module costs (emit, compile, instantiate), until measured (compiled.md: median 0.13-0.17 ms). */
  cost: 0.25,
  /** Interpreted runs before a query is a candidate. */
  minRuns: 2,
  /** Compiled runs (after the first) after which a module that runs slower than the interpreted mean is dropped. */
  probation: 4,
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** The SPARQL extension groups (EXTENSIONS.md, "Capabilities"), in bit order. */
export const EXTENSION_GROUPS = ['Math', 'Text', 'Locale', 'Matches', 'Json'].map((g) => `https://semblance.dev/ns/sparql#${g}`)

const math = (op: number, x: number, y: number): number => MATH_OPS[op]?.(x, y) ?? NaN

/** Compile an engine build once; each `Engine` is a fresh instance (a fresh store). */
export async function compile(bytes: BufferSource): Promise<WebAssembly.Module> {
  return WebAssembly.compile(bytes)
}

export class EngineError extends Error {
  /** A query stopped by its budget (setDeadline, setFuel): code -2. */
  readonly interrupted: boolean
  /** A run or update waiting for SERVICE results or LOADed documents (ABI.md, "Optional: fetching"): code -3. */
  readonly waiting: boolean
  constructor(message: string, interrupted = false, waiting = false) {
    super(message)
    this.interrupted = interrupted
    this.waiting = waiting
    if (interrupted) this.name = 'QueryInterrupted'
  }
}

export class Engine {
  private x: Exports
  private inClockImport = false
  private queryDepth = 0
  private clockFault: { cause: unknown } | undefined

  /** @internal A callback may inspect cached metadata, but may not reenter this instance. */
  assertNotInClock(): void {
    if (this.inClockImport) throw new EngineError('same-instance engine entry from clock callback')
  }

  private queryCall<T>(invoke: () => T): T {
    this.assertNotInClock()
    this.queryDepth++
    try {
      const value = invoke()
      const fault = this.clockFault
      if (fault) {
        this.clockFault = undefined
        const error = new EngineError('engine clock callback failed', true)
        Object.defineProperty(error, 'cause', { value: fault.cause })
        throw error
      }
      return value
    } finally {
      this.queryDepth--
      // A separate native trap is not turned into a claimed clock-only recovery.
      if (this.queryDepth === 0) this.clockFault = undefined
    }
  }
  /** Compile a prepared query (for its current bound variables) on its n-th run; 0: never. */
  autoCompile = 0
  /**
   * Compile in idle time (compileIdle), most worthwhile first, the queries whose
   * measured runs say compiling pays: runs are timed while this is on.
   */
  idleCompile = false
  readonly stats: CompileStats = { compiled: 0, declined: new Map(), emitMs: 0, wasmMs: 0, bytes: 0, compiledRuns: 0, interpretedRuns: 0, idleCompiled: 0, idleMs: 0, reverted: 0, fallbacks: 0 }
  /** @internal Interpreted (query, bound variables) profiles not yet compiled: idle-time candidates. */
  readonly candidates = new Set<Profile>()
  /** Compiled modules' measured runs against their interpreted ones (the saving, measured). */
  private measured = { interpretedMs: 0, compiledMs: 0, profiles: 0 }
  /** What compiled in idle time, for reports (compiled-pages.ts --profiles). */
  readonly idleCompiledProfiles: Profile[] = []
  private modules = 0

  /** The time zone `sx:formatDateTime` uses when its options name none (undefined: the host's own). */
  timeZone: string | undefined

  /** `now` replaces the clock (`env.now`), for tests of the query budget. */
  constructor(module: WebAssembly.Module, now?: () => number) {
    const env = {
      now: () => {
        const prior = this.inClockImport
        this.inClockImport = true
        try {
          // Once one query clock failed, later polls preserve that first fault.
          if (this.clockFault && this.queryDepth > 0) return NaN
          const value = (now ?? Date.now)()
          if (!Number.isFinite(value)) throw new TypeError('engine clock must return finite milliseconds')
          return value
        } catch (cause) {
          if (this.queryDepth === 0) throw cause // unbudgeted/update failure remains unsupported
          this.clockFault ??= { cause }
          return NaN // native query cleanup must run before the host raises the cause
        } finally {
          this.inClockImport = prior
        }
      },
      random: () => Math.random(),
      math,
      intl: intlImport(
        () => this.x.memory,
        () => this.timeZone,
      ),
    }
    this.x = new WebAssembly.Instance(module, { env }).exports as unknown as Exports
    const v = this.x.abi_version()
    if (v !== ABI_VERSION) throw new Error(`engine ABI ${v}, host expects ${ABI_VERSION}`)
  }

  /** The instance's linear memory (a compaction watches the one it dropped until it is collected). */
  get memory(): WebAssembly.Memory {
    return this.x.memory
  }

  /** Drop the instance, so its memory can be collected while this object is still referenced; the engine must not be used afterwards. */
  dispose(): void {
    this.assertNotInClock()
    this.x = undefined as unknown as Exports
  }

  // --- memory ---------------------------------------------------------------

  /** Write strings back to back into the input buffer; returns their byte lengths. */
  private put(...strings: string[]): number[] {
    let max = 0
    for (const s of strings) max += s.length * 3
    let at = this.x.input(max)
    const mem = new Uint8Array(this.x.memory.buffer)
    return strings.map((s) => {
      const n = encoder.encodeInto(s, mem.subarray(at)).written
      at += n
      return n
    })
  }

  private putIds(ids: ArrayLike<number>): void {
    const at = this.x.input(ids.length * 4)
    if (!ids.length) return
    new Uint32Array(this.x.memory.buffer, at, ids.length).set(ids)
  }

  private putBytes(bytes: Uint8Array): void {
    const at = this.x.input(bytes.length)
    new Uint8Array(this.x.memory.buffer, at, bytes.length).set(bytes)
  }

  /** A copy of `n` result bytes. */
  private resultBytes(n: number): Uint8Array {
    return new Uint8Array(this.x.memory.buffer, this.x.result_ptr(), n).slice()
  }

  private str(ptr: number, len: number): string {
    return len ? decoder.decode(new Uint8Array(this.x.memory.buffer, ptr, len)) : ''
  }

  /** A copy of `n` result ids. */
  private results(n: number): Uint32Array {
    return new Uint32Array(this.x.memory.buffer, this.x.result_ptr(), n).slice()
  }

  private check(r: number): number {
    if (r < 0) throw new EngineError(this.str(this.x.error_ptr(), this.x.error_len()) || `engine error ${r}`, r === -2, r === -3)
    return r
  }

  /** The SPARQL extension groups this build implements, as IRIs (EXTENSIONS.md). */
  get extensions(): ReadonlySet<string> {
    this.assertNotInClock()
    const bits = this.x.extensions?.() ?? 0
    return new Set(EXTENSION_GROUPS.filter((_, i) => bits & (1 << i)))
  }

  // --- query budget ------------------------------------------------------------

  /** Whether this build can stop a query (ABI.md, "Query budget"). */
  get budgeted(): boolean {
    return !!this.x.set_deadline
  }

  /** Queries running past `atMs` (on the `env.now` clock) stop with an interrupted error; undefined: no deadline. */
  setDeadline(atMs?: number): void {
    this.assertNotInClock()
    this.x.set_deadline?.(atMs ?? 0)
  }

  /** Queries taking more than `steps` evaluation steps stop with an interrupted error; undefined: unlimited. */
  setFuel(steps?: number): void {
    this.assertNotInClock()
    this.x.set_fuel?.((steps ?? 0) >>> 0)
  }

  // --- fetching (ABI.md, "Optional: fetching") --------------------------------

  /** Whether this build runs SERVICE and LOAD with the host fetching. */
  get fetches(): boolean {
    return !!this.x.fetch_count
  }

  /** Every request since fetchClear, answered or not. */
  fetchRequests(): FetchRequest[] {
    const x = this.x
    const out: FetchRequest[] = []
    const n = x.fetch_count?.() ?? 0
    for (let i = 0; i < n; i++) {
      const count = this.check(x.fetch_request!(i))
      const head = new Uint32Array(x.memory.buffer, x.result_ptr(), 5)
      const [state, kind, target, width, asked] = [head[0]!, head[1]!, head[2]!, head[3]!, head[4]!]
      const rows = new Uint32Array(x.memory.buffer, x.result_ptr() + 20, count * width).slice()
      const vars = Array.from({ length: width }, (_, j) => this.str(x.fetch_var_ptr!(i, j), x.fetch_var_len!(i, j)))
      out.push({ index: i, state, kind, target, asked: asked === 1, text: this.str(x.fetch_text_ptr!(i), x.fetch_text_len!(i)), vars, rows, count })
    }
    return out
  }

  /** Answer request `i`: `count` rows of its variables' ids (SERVICE), or `count` triples (LOAD). */
  fetchAnswer(i: number, ids: ArrayLike<number>, count: number): void {
    this.putIds(ids)
    this.check(this.x.fetch_answer!(i, count))
  }

  fetchFail(i: number, why: string): void {
    const [n] = this.put(why)
    this.check(this.x.fetch_fail!(i, n!))
  }

  fetchClear(): void {
    this.x.fetch_clear?.()
  }

  // --- terms ----------------------------------------------------------------

  iri(value: string): number {
    this.assertNotInClock()
    return this.check(this.x.intern_iri(this.put(value)[0]!))
  }
  bnode(label?: string): number {
    this.assertNotInClock()
    return this.check(label === undefined ? this.x.fresh_bnode() : this.x.intern_bnode(this.put(label)[0]!))
  }
  literal(value: string, datatype = 0): number {
    this.assertNotInClock()
    return this.check(this.x.intern_literal(this.put(value)[0]!, datatype))
  }
  langLiteral(value: string, lang: string, dir: Direction = 0): number {
    this.assertNotInClock()
    const [v, l] = this.put(value, lang)
    return this.check(this.x.intern_lang_literal(v!, l!, dir))
  }
  triple(s: number, p: number, o: number): number {
    this.assertNotInClock()
    return this.check(this.x.intern_triple(s, p, o))
  }
  lookupIri(value: string): number {
    this.assertNotInClock()
    return this.x.lookup_iri(this.put(value)[0]!)
  }

  kind(id: number): Kind {
    this.assertNotInClock()
    return this.x.term_kind(id)
  }
  value(id: number): string {
    this.assertNotInClock()
    return this.str(this.x.term_value_ptr(id), this.x.term_value_len(id))
  }
  datatype(id: number): number {
    this.assertNotInClock()
    return this.x.term_datatype(id)
  }
  lang(id: number): string {
    this.assertNotInClock()
    return this.str(this.x.term_lang_ptr(id), this.x.term_lang_len(id))
  }
  direction(id: number): Direction {
    this.assertNotInClock()
    return this.x.term_direction(id) as Direction
  }
  tripleParts(id: number): [number, number, number] {
    this.assertNotInClock()
    return [this.x.triple_subject(id), this.x.triple_predicate(id), this.x.triple_object(id)]
  }
  termCount(): number {
    this.assertNotInClock()
    return this.x.term_count()
  }
  /** The byte length of the instance's linear memory: its high-water mark, since WebAssembly memory never shrinks. */
  memoryBytes(): number {
    return this.x.memory.buffer.byteLength
  }
  /** The UTF-8 bytes of every live term's value and language tag, by a walk of the dictionary (O(terms)). */
  termBytes(): number {
    this.assertNotInClock()
    const x = this.x
    let live = x.term_count()
    let bytes = 0
    for (let id = 1; live > 0; id++) {
      if (!x.term_kind(id)) continue
      live--
      bytes += x.term_value_len(id) + x.term_lang_len(id)
    }
    return bytes
  }

  // --- store ----------------------------------------------------------------

  add(s: number, p: number, o: number, g = DEFAULT_GRAPH): boolean {
    this.assertNotInClock()
    return this.check(this.x.add(s, p, o, g)) === 1
  }
  remove(s: number, p: number, o: number, g = DEFAULT_GRAPH): boolean {
    this.assertNotInClock()
    return this.check(this.x.remove(s, p, o, g)) === 1
  }
  has(s: number, p: number, o: number, g = DEFAULT_GRAPH): boolean {
    this.assertNotInClock()
    return this.x.has(s, p, o, g) === 1
  }
  /** Matching quads, 4 ids each. `g = 0`: all graphs. */
  match(s = 0, p = 0, o = 0, g = 0): Uint32Array {
    this.assertNotInClock()
    return this.results(this.check(this.x.match(s, p, o, g)) * 4)
  }
  /**
   * The matches of several patterns (4 ids each, as `match` takes them) in one call: each
   * pattern's quads, 4 ids each, in order.
   */
  matchBatch(patterns: ArrayLike<number>): Uint32Array[] {
    const n = patterns.length / 4
    this.putIds(patterns)
    const total = this.check(this.x.match_batch(n))
    const all = this.results(n + total * 4)
    const out: Uint32Array[] = new Array(n)
    for (let i = 0, at = n; i < n; i++) {
      const end = at + all[i]! * 4
      out[i] = all.subarray(at, end)
      at = end
    }
    return out
  }
  apply(removes: ArrayLike<number>, adds: ArrayLike<number>): void {
    this.assertNotInClock()
    const all = new Uint32Array(removes.length + adds.length)
    all.set(removes)
    all.set(adds, removes.length)
    this.putIds(all)
    this.check(this.x.apply(removes.length / 4, adds.length / 4))
  }
  quadCount(): number {
    this.assertNotInClock()
    return this.x.quad_count()
  }
  load(format: Format, text: string, base = '', graph = DEFAULT_GRAPH): number {
    this.assertNotInClock()
    const [t, b] = this.put(text, base)
    return this.check(this.x.load(format, t!, b!, graph))
  }
  /** Load bytes: a Jelly stream (Format.Jelly). */
  loadBytes(format: Format, bytes: Uint8Array, graph = DEFAULT_GRAPH): number {
    this.putBytes(bytes)
    return this.check(this.x.load(format, bytes.length, 0, graph))
  }
  /** Free unused terms; returns the freed ids. */
  collect(): Uint32Array {
    this.assertNotInClock()
    return this.results(this.check(this.x.collect()))
  }

  // --- Jelly (ABI.md "Jelly") ------------------------------------------------

  /** A reader of one Jelly stream; the statements of a stream of triples go to `graph`. */
  jellyReader(graph = DEFAULT_GRAPH): JellyReader {
    return new JellyReader(this, this.check(this.x.jelly_reader(graph)))
  }
  /** A writer of one Jelly-RDF 1.2 stream. */
  jellyWriter(o: JellyOptions): JellyWriter {
    const d = JELLY_DEFAULTS
    return new JellyWriter(this, this.check(this.x.jelly_writer(o.physical, o.streamType ?? 0, o.rdfVersion ?? 0, o.maxNames ?? d.maxNames, o.maxPrefixes ?? d.maxPrefixes, o.maxDatatypes ?? d.maxDatatypes, o.frameRows ?? d.frameRows)))
  }
  /** @internal */
  jellyFrame(h: number, frame: Uint8Array, mode: number): Uint32Array | number {
    this.putBytes(frame)
    const n = this.check(this.x.jelly_frame(h, frame.length, mode))
    return mode & 2 ? this.results(n * 4) : n
  }
  /** @internal */
  jellyEnds(h: number): Uint32Array {
    return this.results(this.check(this.x.jelly_ends(h)))
  }
  /** @internal */
  jellyFinish(h: number): boolean {
    return this.check(this.x.jelly_finish(h)) === 1
  }
  /** @internal */
  jellyWrite(h: number, quads: ArrayLike<number>): Uint8Array {
    this.putIds(quads)
    return this.resultBytes(this.check(this.x.jelly_write(h, quads.length / 4)))
  }
  /** @internal */
  jellyMessage(h: number): void {
    this.check(this.x.jelly_message(h))
  }
  /** @internal */
  jellyFlush(h: number): Uint8Array {
    return this.resultBytes(this.check(this.x.jelly_flush(h)))
  }
  /** @internal */
  jellyRelease(h: number): void {
    this.x?.jelly_release(h)
  }

  // --- queries --------------------------------------------------------------

  prepare(text: string, base = ''): Query {
    this.assertNotInClock()
    const [t, b] = this.put(text, base)
    const h = this.check(this.x.prepare(t!, b!))
    const vars: string[] = []
    for (let i = 0, n = this.x.query_var_count(h); i < n; i++) vars.push(this.str(this.x.query_var_ptr(h, i), this.x.query_var_len(h, i)))
    return new Query(this, h, this.x.query_form(h) as Form, vars)
  }
  /** @internal */
  bindVar(h: number, name: string, id: number): void {
    this.assertNotInClock()
    this.check(this.x.bind(h, this.put(name)[0]!, id))
  }
  /** @internal */
  bindValues(h: number, name: string, ids: ArrayLike<number>): void {
    this.assertNotInClock()
    const at = this.x.input(ids.length * 4 + name.length * 3)
    new Uint32Array(this.x.memory.buffer, at, ids.length).set(ids)
    const n = encoder.encodeInto(name, new Uint8Array(this.x.memory.buffer, at + ids.length * 4)).written
    this.check(this.x.bind_values(h, ids.length, n))
  }
  /** @internal */
  runQuery(h: number, graphs: ArrayLike<number>): number {
    this.assertNotInClock()
    this.putIds(graphs)
    return this.check(this.queryCall(() => this.x.run(h, graphs.length)))
  }
  /** Milliseconds one module costs (emit, compile, instantiate), as measured so far. */
  private get moduleCost(): number {
    return this.stats.compiled >= 4 ? (this.stats.emitMs + this.stats.wasmMs) / this.stats.compiled : IDLE_COMPILE.cost
  }

  /** The fraction of a run's time compiling saves, as measured so far. */
  private get saving(): number {
    const m = this.measured
    return m.profiles >= 8 && m.interpretedMs > 0 ? Math.max(0, 1 - m.compiledMs / m.interpretedMs) : IDLE_COMPILE.saving
  }

  /** @internal A compiled profile's runs, for the measured saving. */
  noteCompiled(interpretedMean: number, compiledMean: number): void {
    this.assertNotInClock()
    this.measured.interpretedMs += interpretedMean
    this.measured.compiledMs += compiledMean
    this.measured.profiles++
  }

  /** @internal A module was dropped (slower than interpreted, or its query released). */
  dropModule(): void {
    this.assertNotInClock()
    this.modules--
  }

  /**
   * Idle time: compile, within `budgetMs`, the candidates whose measured runs
   * say compiling pays (what their runs so far took, times the saving, beats
   * a module's cost), the most time saved first; at most IDLE_COMPILE.perSlice
   * modules a slice and IDLE_COMPILE.maxModules in all. Returns whether
   * worthwhile candidates remain.
   */
  compileIdle(budgetMs: number): boolean {
    this.assertNotInClock()
    if (!this.idleCompile || !this.x.compile || !this.candidates.size) return false
    const t0 = performance.now()
    const until = t0 + budgetMs
    const cost = this.moduleCost
    const saving = this.saving
    const worth: Profile[] = []
    for (const p of this.candidates) if (p.runs >= IDLE_COMPILE.minRuns && p.ms * saving >= cost) worth.push(p)
    worth.sort((a, b) => b.ms - a.ms)
    let done = 0
    for (const p of worth) {
      // a module's cost, and its first run (compileShape warms it)
      if (done >= IDLE_COMPILE.perSlice || this.modules >= IDLE_COMPILE.maxModules || performance.now() + cost + p.ms / p.runs > until) break
      this.candidates.delete(p)
      if (p.query.compileShape(p.shape) === null) {
        this.stats.idleCompiled++
        // For reports, the latest: modules come and go (slower than interpreted ones are dropped).
        if (this.idleCompiledProfiles.push(p) > IDLE_COMPILE.maxModules) this.idleCompiledProfiles.shift()
      }
      done++
    }
    this.stats.idleMs += performance.now() - t0
    return done < worth.length && this.modules < IDLE_COMPILE.maxModules
  }

  /** Whether this engine build can compile queries. */
  get canCompile(): boolean {
    return typeof this.x.compile === 'function'
  }
  /**
   * @internal The compiled module for query h, as it is bound now; a string
   * says why the engine declined.
   */
  compileQuery(h: number): CompiledExports | string {
    this.assertNotInClock()
    if (!this.x.compile) return 'engine cannot compile'
    let t = performance.now()
    const n = this.x.compile(h)
    if (n < 0) {
      const why = this.str(this.x.error_ptr(), this.x.error_len())
      this.stats.declined.set(why, (this.stats.declined.get(why) ?? 0) + 1)
      return why
    }
    const bytes = new Uint8Array(this.x.memory.buffer, this.x.result_ptr(), n).slice()
    const t1 = performance.now()
    this.stats.emitMs += t1 - t
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { engine: this.x as unknown as WebAssembly.ModuleImports })
    t = performance.now()
    this.stats.wasmMs += t - t1
    this.stats.compiled++
    this.modules++
    this.stats.bytes += n
    return instance.exports as unknown as CompiledExports
  }
  /** @internal The bytes of query h's compiled module (or why not), without instantiating it. */
  compiledBytes(h: number): Uint8Array<ArrayBuffer> | string {
    this.assertNotInClock()
    if (!this.x.compile) return 'engine cannot compile'
    const n = this.x.compile(h)
    if (n < 0) return this.str(this.x.error_ptr(), this.x.error_len())
    return new Uint8Array(this.x.memory.buffer, this.x.result_ptr(), n).slice()
  }
  /** @internal */
  instantiateCompiled(module: WebAssembly.Module): CompiledExports {
    this.assertNotInClock()
    return new WebAssembly.Instance(module, { engine: this.x as unknown as WebAssembly.ModuleImports }).exports as unknown as CompiledExports
  }
  /** @internal A compiled run stopped by the budget (-2): its error. */
  interrupted(): never {
    this.assertNotInClock()
    throw new EngineError(this.str(this.x.error_ptr(), this.x.error_len()) || 'interrupted', true)
  }
  /** @internal Run a compiled query; negative: its error (the caller falls back, except -2: interrupted). */
  runCompiled(c: CompiledExports, graphs: ArrayLike<number>): number {
    this.assertNotInClock()
    this.putIds(graphs)
    return this.queryCall(() => c.run(graphs.length))
  }
  /** @internal */
  resultIds(n: number): Uint32Array {
    this.assertNotInClock()
    return this.results(n)
  }
  /** @internal */
  releaseQuery(h: number): void {
    this.assertNotInClock()
    this.x.release(h)
  }
  parseUpdate(text: string, base = ''): void {
    this.assertNotInClock()
    const [t, b] = this.put(text, base)
    this.check(this.x.parse_update(t!, b!))
  }
  update(text: string, base = ''): void {
    this.assertNotInClock()
    const [t, b] = this.put(text, base)
    this.check(this.x.update(t!, b!))
  }
}

export type Solutions =
  | { form: Form.Select; vars: string[]; count: number; rows: Uint32Array }
  | { form: Form.Construct | Form.Describe; triples: Uint32Array }
  | { form: Form.Ask; value: boolean }

export class Query {
  /** The variables bound now, with their values (one id, or several from bindValues). */
  private readonly bound = new Map<string, number | ArrayLike<number>>()
  /** Compiled modules by bound variables; a string: why the engine declined, or that compiled ran slower. */
  private readonly compiled = new Map<string, CompiledExports | string>()
  private readonly runs = new Map<string, number>()
  /** Timed runs by bound variables, while the engine compiles in idle time. */
  private readonly profiles = new Map<string, Profile>()

  constructor(
    private readonly engine: Engine,
    readonly handle: number,
    readonly form: Form,
    readonly vars: string[],
  ) {}

  bind(name: string, id: number): this {
    this.engine.assertNotInClock()
    this.engine.bindVar(this.handle, name, id)
    if (id) this.bound.set(name, id)
    else this.bound.delete(name)
    return this
  }

  /** Bind a variable to several terms: the results of running once with each. */
  bindValues(name: string, ids: ArrayLike<number>): this {
    this.engine.assertNotInClock()
    this.engine.bindValues(this.handle, name, ids)
    if (ids.length) this.bound.set(name, ids)
    else this.bound.delete(name)
    return this
  }

  private get shape(): string {
    return this.bound.size ? [...this.bound.keys()].sort().join(' ') : ''
  }

  /**
   * Compile this query for the variables bound now (their values may change);
   * later runs with the same variables bound use the compiled module. Returns
   * null, or why the engine declined (runs then stay interpreted).
   */
  compile(): string | null {
    this.engine.assertNotInClock()
    const key = this.shape
    let c = this.compiled.get(key)
    if (c === undefined) this.compiled.set(key, (c = this.engine.compileQuery(this.handle)))
    return typeof c === 'string' ? c : null
  }

  /**
   * @internal Compile for a set of bound variables (`shape`, as the profiles
   * name it), restoring the bindings of now afterwards: a module depends on
   * which variables are bound, not on their values, so each is bound to a
   * term it was bound to lately. Then the module runs once on them: the
   * engine compiles a module's functions at their first call, which should
   * happen now, in idle time, rather than on the next interaction's path.
   */
  compileShape(shape: string): string | null {
    this.engine.assertNotInClock()
    const warm = (why: string | null) => {
      const c = this.compiled.get(shape)
      if (why !== null || typeof c !== 'object') return why
      const n = this.engine.runCompiled(c, this.profiles.get(shape)?.graphs ?? [])
      // Failed (not stopped by the budget): it would fail on the next run too.
      if (n >= 0 || n === -2) return null
      this.compiled.set(shape, 'compiled run failed')
      this.engine.dropModule()
      return 'compiled run failed'
    }
    if (shape === this.shape) return warm(this.compile())
    const want = shape ? shape.split(' ') : []
    const saved = new Map(this.bound)
    for (const name of saved.keys()) if (!want.includes(name)) this.unbind(name)
    for (const name of want) if (!this.bound.has(name)) this.bindValues(name, [this.profiles.get(shape)?.sample?.get(name) ?? 1])
    try {
      return warm(this.compile())
    } finally {
      for (const name of want) if (!saved.has(name)) this.unbind(name)
      for (const [name, v] of saved) if (this.bound.get(name) !== v) typeof v === 'number' ? this.bind(name, v) : this.bindValues(name, v)
    }
  }

  private unbind(name: string): void {
    if (typeof this.bound.get(name) === 'number') this.bind(name, 0)
    else this.bindValues(name, [])
  }

  /** Whether runs with the variables bound now use a compiled module. */
  get isCompiled(): boolean {
    return typeof this.compiled.get(this.shape) === 'object'
  }

  run(graphs: ArrayLike<number> = []): Solutions {
    this.engine.assertNotInClock()
    const key = this.shape
    let c = this.compiled.get(key)
    if (c === undefined && this.engine.autoCompile) {
      const n = (this.runs.get(key) ?? 0) + 1
      this.runs.set(key, n)
      if (n >= this.engine.autoCompile) this.compiled.set(key, (c = this.engine.compileQuery(this.handle)))
    }
    const timed = this.engine.idleCompile && (c === undefined || typeof c === 'object')
    const t0 = timed ? performance.now() : 0
    let n = -1
    if (typeof c === 'object') {
      n = this.engine.runCompiled(c, graphs)
      if (n >= 0) this.engine.stats.compiledRuns++
      // Stopped by the budget: the interpreter would be too, so no fallback.
      else if (n === -2) this.engine.interrupted()
      else {
        // Failed: run interpreted, now and from now on (it would fail again).
        this.engine.stats.fallbacks++
        this.compiled.set(key, 'compiled run failed')
        this.engine.dropModule()
      }
    }
    if (n < 0) {
      n = this.engine.runQuery(this.handle, graphs)
      this.engine.stats.interpretedRuns++
    }
    if (timed) this.profile(key, typeof c === 'object' && n >= 0, performance.now() - t0, graphs)
    if (this.form === Form.Ask) return { form: Form.Ask, value: n === 1 }
    if (this.form === Form.Select) return { form: Form.Select, vars: this.vars, count: n, rows: this.engine.resultIds(n * this.vars.length) }
    return { form: this.form, triples: this.engine.resultIds(n * 3) }
  }

  /**
   * Idle-time compilation's measurements: an interpreted run makes the query a
   * candidate; a compiled module that, after its probation, runs slower than
   * the interpreter did is dropped, and the query stays interpreted.
   */
  private profile(key: string, compiled: boolean, ms: number, graphs: ArrayLike<number>): void {
    let p = this.profiles.get(key)
    if (!p) {
      p = { query: this, shape: key, runs: 0, ms: 0, combos: 0, compiledRuns: 0, compiledMs: 0, compiledCombos: 0 }
      this.profiles.set(key, p)
    }
    if (!compiled) {
      p.runs++
      p.ms += ms
      p.combos += this.combos()
      // values it was bound to lately, to compile and warm the module with
      if (key) p.sample = this.sample()
      p.graphs = Array.from(graphs)
      if (!this.compiled.has(key)) this.engine.candidates.add(p)
      return
    }
    // A module's first run here is not counted: WebAssembly engines start new code on a baseline tier.
    if (p.compiledRuns++ === 0 || p.compiledRuns > IDLE_COMPILE.probation + 1) return
    p.compiledMs += ms
    p.compiledCombos += this.combos()
    // Per binding combination (a run over many foci is not one over a few): twice as slow
    // drops it at once, slower at all by the end of its probation.
    const interpreted = p.ms / p.combos
    const compiledMean = p.compiledMs / p.compiledCombos
    const done = p.compiledRuns === IDLE_COMPILE.probation + 1
    const slower = compiledMean > interpreted * (done ? 1 : 2)
    if (slower) {
      this.compiled.set(key, 'slower compiled')
      this.engine.dropModule()
      this.engine.stats.reverted++
    }
    if (done || slower) {
      this.engine.noteCompiled(interpreted, compiledMean)
      p.compiledRuns = IDLE_COMPILE.probation + 2
    }
  }

  /** The binding combinations of a run: the product of how many values each bound variable has. */
  private combos(): number {
    let n = 1
    for (const v of this.bound.values()) if (typeof v !== 'number') n *= v.length
    return n
  }

  /** One value of each bound variable, for compiling this shape later. */
  private sample(): Map<string, number> {
    const m = new Map<string, number>()
    for (const [name, v] of this.bound) m.set(name, typeof v === 'number' ? v : v[0]!)
    return m
  }

  release(): void {
    this.engine.assertNotInClock()
    for (const p of this.profiles.values()) this.engine.candidates.delete(p)
    for (const c of this.compiled.values()) if (typeof c === 'object') this.engine.dropModule()
    this.engine.releaseQuery(this.handle)
  }
}

/** A reader of one Jelly stream (Engine.jellyReader): one frame at a time. */
export class JellyReader {
  constructor(
    private readonly e: Engine,
    readonly handle: number,
  ) {}
  /** Read a bare frame into the store; returns how many statements it had. */
  add(frame: Uint8Array): number {
    return this.e.jellyFrame(this.handle, frame, 1) as number
  }
  /** Read a bare frame; returns its statements (4 ids each, in order), adding them to the store too when `add`. */
  read(frame: Uint8Array, add = false): Uint32Array {
    return this.e.jellyFrame(this.handle, frame, add ? 3 : 2) as Uint32Array
  }
  /** Where RDF Messages ended in the last frame read: statements before each end. */
  ends(): Uint32Array {
    return this.e.jellyEnds(this.handle)
  }
  /** The end of the stream: whether the message in progress ends here. */
  finish(): boolean {
    return this.e.jellyFinish(this.handle)
  }
  release(): void {
    this.e.jellyRelease(this.handle)
  }
}

/** A writer of one Jelly-RDF 1.2 stream (Engine.jellyWriter). Its output is delimited frames. */
export class JellyWriter {
  constructor(
    private readonly e: Engine,
    readonly handle: number,
  ) {}
  /** Add statements (4 ids each); returns the frames they completed (often none). */
  write(quads: ArrayLike<number>): Uint8Array {
    return this.e.jellyWrite(this.handle, quads)
  }
  /** End the current RDF Message. */
  message(): void {
    this.e.jellyMessage(this.handle)
  }
  /** The pending statements as a frame (the first carries the stream options). */
  flush(): Uint8Array {
    return this.e.jellyFlush(this.handle)
  }
  release(): void {
    this.e.jellyRelease(this.handle)
  }
}

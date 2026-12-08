import type { Quad, Quad_Graph, Quad_Object, Quad_Predicate, Quad_Subject, Term } from '@rdfjs/types'
import type * as Ox from 'oxigraph'
import { DataFactory } from 'n3'
import { dumpJellyOf, jellyFramesOf, jellyReaderInto, readJellyInto } from '../jelly/store.ts'
import { doesNotFetch, type Factory, type GraphStore } from './types.ts'

const COMPACT_MIN = 5_000
/** N-Quads lines parsed at a time in a rebuild's slice (between looks at the clock). */
const COPY_SLICE = 256
/** Past this many times the threshold of deletions with no idle time to rebuild in, it rebuilds at once. */
const NO_IDLE = 4

const free = (t: unknown) => (t as { free?: () => void }).free?.()

/** A term of Oxigraph's as a plain RDF/JS one, its WebAssembly object released. */
function plainTerm(t: Ox.Term): Term {
  if (t.termType === 'Quad') return plainQuad(t as Ox.Quad)
  const f = DataFactory
  const plain = (): Term => {
    switch (t.termType) {
      case 'NamedNode':
        return f.namedNode(t.value)
      case 'BlankNode':
        return f.blankNode(t.value)
      case 'DefaultGraph':
        return f.defaultGraph()
      case 'Literal': {
        if (t.language) return f.literal(t.value, t.direction ? ({ language: t.language, direction: t.direction } as never) : t.language)
        const datatype = t.datatype
        const literal = f.literal(t.value, f.namedNode(datatype.value))
        free(datatype)
        return literal
      }
      default:
        throw new Error(`Oxigraph returned a ${t.termType} term`)
    }
  }
  const term = plain()
  free(t)
  return term
}

/** A quad of Oxigraph's as a plain RDF/JS one, its WebAssembly objects released. */
export function plainQuad(q: Ox.Quad): Quad {
  const quad = DataFactory.quad(plainTerm(q.subject as Ox.Term) as Quad_Subject, plainTerm(q.predicate as Ox.Term) as Quad_Predicate, plainTerm(q.object as Ox.Term) as Quad_Object, plainTerm(q.graph as Ox.Term) as Quad_Graph)
  free(q)
  return quad
}

/**
 * A query's result in plain RDF/JS terms: solutions, quads, or a boolean as it is. Each of Oxigraph's
 * own terms is a WebAssembly object that lives in its one memory, capped at 4 GiB, until it is freed
 * or a finalizer does so, and finalizers run only between tasks: a synchronous stretch of queries (a
 * test that sweeps a site) fills the memory with terms it no longer holds, and Oxigraph traps
 * ("RuntimeError: unreachable"). So no term of Oxigraph's outlives the call that returned it.
 */
export function plainResult<T>(result: unknown): T {
  if (!Array.isArray(result)) return result as T
  return result.map((r: Map<string, Ox.Term> | Ox.Quad) => (r instanceof Map ? new Map([...r].map(([k, t]) => [k, plainTerm(t)])) : plainQuad(r))) as T
}

/**
 * `query` for a store that runs SPARQL synchronously and fetches nothing (Oxigraph's JavaScript
 * build has no HTTP client): its own errors for SERVICE and LOAD, said plainly. A SERVICE SILENT
 * answers as an unreachable endpoint does, with no solutions there.
 */
export async function answerLocally<T>(kind: string, run: () => T): Promise<T> {
  try {
    return run()
  } catch (err) {
    const message = (err as Error).message ?? ''
    if (/^The service .* is not supported|HTTP client is not available/.test(message))
      throw doesNotFetch(kind)
    throw err
  }
}

/**
 * Oxigraph adapter. The module is injected because Node (`oxigraph/node.js`)
 * and browsers (`oxigraph/web.js`, needs `init()`) load it differently.
 */
export function oxigraphStore(ox: typeof Ox): GraphStore {
  let store = new ox.Store()
  // Terms the engine makes are plain RDF/JS objects (N3's), which Oxigraph accepts: each of its
  // own terms is a WASM object registered with a FinalizationRegistry, and making millions of them
  // (every namedNode() of every rule) left V8 a backlog of weak cells that made every collection,
  // and so every turn, slower the longer a page or a test process ran.
  const factory = DataFactory as unknown as Factory
  // Oxigraph's in-memory store keeps deleted quads as dead versions that every
  // later lookup of the same pattern walks, so a sliding window (a bounded log,
  // replaced metrics) gets slower forever. Rebuild from the live quads once the
  // deletions since the last rebuild reach half of them: amortized O(1) per write.
  // The rebuild runs in idle slices (`maintain`), as the hybrid store's does: the live quads are
  // dumped as N-Quads once, then parsed into a fresh store a slice at a time, writes going to both
  // copies meanwhile, and the fresh one is swapped in when complete. (Copying them out as quads
  // and back took seconds with the site loaded, at whichever delete crossed the line.) A host that
  // never gives idle time still compacts, at once, past a few times the threshold.
  let deletes = 0
  let disposed = false
  let threshold = COMPACT_MIN
  let rebuild: { fresh: Ox.Store; lines: string[]; next: number; deleted: Quad[] } | undefined
  const due = () => deletes > threshold
  const start = () => {
    const text = store.dump({ format: 'application/n-quads' }) as string
    rebuild = { fresh: new ox.Store(), lines: text.split('\n'), next: 0, deleted: [] }
    deletes = 0
  }
  /** Parse what is left of the rebuild until `until` (performance.now()), and swap when complete. */
  const copy = (until: number) => {
    const r = rebuild!
    // (A slice at least, whatever the budget: each call makes progress.)
    do {
      const end = Math.min(r.lines.length, r.next + COPY_SLICE)
      // (ox.parse keeps blank nodes' labels, which Store.load would rename.)
      for (const q of ox.parse(r.lines.slice(r.next, end).join('\n'), { format: 'application/n-quads' }) as Ox.Quad[]) r.fresh.add(q), free(q)
      r.next = end
    } while (r.next < r.lines.length && performance.now() < until)
    if (r.next < r.lines.length) return
    // What was deleted while it ran may have come back with a later slice of the dump.
    for (const q of r.deleted) if (!store.has(q as Ox.Quad)) r.fresh.delete(q as Ox.Quad)
    free(store)
    store = r.fresh
    rebuild = undefined
    threshold = Math.max(COMPACT_MIN, store.size / 2)
  }
  /** A write that bypasses add and delete (Turtle, Jelly, an update): the rebuild in flight is dropped, and starts again later. */
  const abandon = () => {
    if (!rebuild) return
    free(rebuild.fresh)
    rebuild = undefined
    deletes = threshold + 1
  }
  return {
    kind: 'oxigraph',
    factory,
    sparql: true,
    crossGraphMatch: true,
    add: (q) => {
      store.add(q as Ox.Quad)
      rebuild?.fresh.add(q as Ox.Quad)
    },
    delete: (q) => {
      store.delete(q as Ox.Quad)
      if (rebuild) rebuild.fresh.delete(q as Ox.Quad), rebuild.deleted.push(q)
      // No idle time came: compact now (finishing the rebuild in flight, if one is).
      if (++deletes > threshold * NO_IDLE) {
        if (!rebuild) start()
        copy(Infinity)
      }
    },
    has: (q) => store.has(q as Ox.Quad),
    match: (s, p, o, g) => store.match(s as Ox.Term, p as Ox.Term, o as Ox.Term, g as Ox.Term).map(plainQuad),
    select(query: string, graphs: Quad_Graph[]) {
      return plainResult(store.query(query, { default_graph: graphs as Ox.NamedNode[] }))
    },
    construct(query: string, graphs: Quad_Graph[]): Quad[] {
      return plainResult(store.query(query, { default_graph: graphs as Ox.NamedNode[] }))
    },
    query: (query, opts = {}) => answerLocally('oxigraph', () => plainResult(store.query(query, opts.graphs ? { default_graph: opts.graphs as Ox.NamedNode[] } : {}))),
    update: (update) =>
      answerLocally('oxigraph', () => {
        abandon()
        store.update(update)
      }),
    loadTurtle: (text) => {
      abandon()
      store.load(text, { format: 'text/turtle' })
    },
    loadJelly: (bytes, graph) => {
      abandon()
      return readJellyInto((q) => store.add(q as Ox.Quad), bytes, graph)
    },
    dumpJelly: (graph, options) => dumpJellyOf(store.match(null, null, null, (graph ?? null) as Ox.Term).map(plainQuad), options),
    jellyReader: (graph) => {
      abandon()
      return jellyReaderInto((q) => (store.add(q as Ox.Quad), rebuild?.fresh.add(q as Ox.Quad)), graph)
    },
    jellyFrames: (graph, options) => jellyFramesOf(store.match(null, null, null, (graph ?? null) as Ox.Term).map(plainQuad), options),
    maintain(budgetMs) {
      if (disposed) return false
      if (!rebuild) {
        if (!due()) return false
        start()
      }
      copy(performance.now() + budgetMs)
      return rebuild !== undefined || due()
    },
    size: () => store.size,
    dispose() {
      // Once only: freeing twice would hand Oxigraph a dangling pointer.
      if (disposed) return
      disposed = true
      free(store)
      if (rebuild) free(rebuild.fresh)
      rebuild = undefined
    },
  }
}


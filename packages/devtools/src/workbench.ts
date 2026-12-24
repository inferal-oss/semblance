// The query workbench is the site's (demo/gallery/_workbench.ttl), over the panel's store. Its queries
// are about the inspected page, though, so the page answers them: a run reaches the store as it
// would anywhere, gets the page's last answer to that text, and is run again when a new one has come.
import type { Quad, Term } from '@rdfjs/types'
import { DataFactory } from 'n3'
import { prefixesFor } from '../../../src/prefixes.ts'
import type { MountedApp } from '../../../src/web/mount.ts'
import type { QueryResult, TermRecord } from './agent.ts'

const UI = 'https://semblance.dev/demo#'
const C = 'https://semblance.dev/ns/component#'
const DT = 'https://semblance.dev/ns/devtools#'
const SEM = 'https://semblance.dev/ns/core#'

export const term = (t: TermRecord): Term =>
  t.kind === 'iri' ? DataFactory.namedNode(t.value) : t.kind === 'blank' ? DataFactory.blankNode(t.value) : DataFactory.literal(t.value, t.language || (t.datatype ? DataFactory.namedNode(t.datatype) : undefined))
export const quad = (t: { subject: TermRecord; predicate: TermRecord; object: TermRecord }): Quad => DataFactory.quad(term(t.subject) as never, term(t.predicate) as never, term(t.object) as never)

export class Workbench {
  private answer?: { text: string; result: QueryResult }
  /** The run answered, by what asked for it. */
  private answered?: string

  constructor(private readonly app: MountedApp) {
    const { store } = app
    const select = store.select.bind(store)
    const construct = store.construct.bind(store)
    // A run's text comes after the prologue the runtime puts before it.
    const mine = (query: string) => {
      const text = this.query()?.text
      if (!text || !query.endsWith('\n' + text)) return undefined
      const result = this.answer?.text === text ? this.answer.result : ({ rows: [] } as QueryResult)
      if ('error' in result) throw new Error(result.error)
      return result
    }
    store.select = (query, graphs) => {
      const r = mine(query)
      if (!r) return select(query, graphs)
      if ('boolean' in r) return r.boolean as unknown as Map<string, Term>[]
      return 'rows' in r ? r.rows.map((row) => new Map(Object.entries(row).map(([k, t]) => [k, term(t)]))) : []
    }
    store.construct = (query, graphs) => {
      const r = mine(query)
      return r ? ('triples' in r ? r.triples.map(quad) : []) : construct(query, graphs)
    }
    // To follow the page is to ask it again, not to maintain a view of the panel's own graph.
    const f = store.factory
    const follow = f.namedNode(UI + 'queryFollow')
    app.runtime.apply({
      remove: [...store.match(follow, f.namedNode(C + 'controls'), null), ...store.match(follow, f.namedNode(C + 'property'), null)],
      add: [f.quad(follow, f.namedNode(C + 'controls'), f.namedNode(DT + 'session')), f.quad(follow, f.namedNode(C + 'property'), f.namedNode(DT + 'followUpdates'))],
    })
  }

  private one(property: string): string | undefined {
    const f = this.app.store.factory
    return this.app.store.match(f.namedNode(UI + 'currentQuery'), f.namedNode(property), null)[0]?.object.value
  }

  private query() {
    const construct = this.one(SEM + 'construct')
    const text = construct || this.one(SEM + 'select')
    return text ? { text, construct: !!construct, run: Number(this.one(C + 'runCount') ?? 0) } : undefined
  }

  /** Have the page answer the query last run, unless it has: `state` is what the answer is of (the app, and its changes when followed). */
  async step(state: string, ask: (text: string, construct: boolean) => Promise<QueryResult | null>): Promise<void> {
    const q = this.query()
    if (!q) return
    const key = (run: number) => JSON.stringify([q.text, run, state])
    if (key(q.run) === this.answered) return
    const result = (await ask(`${prefixesFor(this.app.store)}\n${q.text}`, q.construct)) ?? { error: 'The page did not answer.' }
    // Another was run meanwhile: the next step asks for that.
    const now = this.query()
    if (now?.text !== q.text || now.run !== q.run) return
    const same = this.answer?.text === q.text && JSON.stringify(this.answer.result) === JSON.stringify(result)
    this.answer = { text: q.text, result }
    this.answered = key(same ? q.run : q.run + 1)
    if (same) return
    const f = this.app.store.factory
    const query = f.namedNode(UI + 'currentQuery')
    const count = f.namedNode(C + 'runCount')
    this.app.runtime.apply({ remove: this.app.store.match(query, count, null), add: [f.quad(query, count, f.literal(String(q.run + 1), f.namedNode('http://www.w3.org/2001/XMLSchema#integer')))] })
  }
}

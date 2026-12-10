// A list whose sort key goes and comes back shows the same items, in the same order, as a page
// rendered from scratch, on every store, with the SPARQL rules and with their function twins (#682).
// The engine stores lost an item added during the session: the from-scratch runs took the same term
// objects, and the store that held the item could no longer find it (test/host-caches.test.ts).
import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/behaviour/events.ts'
import { EX, todoReactions } from '../src/examples/todo.ts'
import { createStore, type StoreKind } from '../src/node/load.ts'
import { C, MOD, NS } from '../src/ns.ts'
import type { Delta } from '../src/rdf.ts'
import { toHTML, toText } from '../src/render/serialize.ts'
import { Runtime } from '../src/runtime.ts'
import { inputQuads, SCREEN_LAYERS, setup, todo } from './helpers.ts'

const page = EX + 'page'
const list = EX + 'todos'
type Prefer = 'sparql' | 'function'

/** The page rendered from scratch from exactly `store`'s input, in a store of its own. */
function fromScratch(kind: StoreKind, from: ReturnType<typeof setup>['store'], prefer: Prefer) {
  const store = createStore(kind)
  for (const q of inputQuads(from)) store.add(store.factory.quad(q.subject, q.predicate, q.object))
  const runtime = new Runtime(store)
  const fail = (e: Error) => {
    throw e
  }
  const screen = runtime.project({ modality: MOD.Screen, layers: SCREEN_LAYERS, prefer }, fail)
  const text = runtime.project({ modality: MOD.Text, prefer, name: 'text' }, fail)
  const out = { html: toHTML(screen.index, page), text: toText(text.index, page) }
  store.dispose?.()
  return out
}

/** The labels a list shows, in order. */
const labels = (html: string) => [...html.matchAll(/~check">([^<]+)</g)].map((m) => m[1])

function app(kind: StoreKind, prefer: Prefer) {
  const s = setup(kind, { prefer })
  const text = s.runtime.project({ modality: MOD.Text, prefer, name: 'text' })
  const bus = new EventBus(s.runtime, s.screen, { functions: todoReactions })
  const f = s.store.factory
  const todos = f.namedNode(list)
  const sortBy = f.namedNode(C.orderProperty)
  const steps: [string, () => void][] = [
    ['type a todo', () => bus.emit(NS.beh + 'Input', EX + 'newTodo', { value: 'Brand new' })],
    ['add it', () => bus.emit(NS.beh + 'Click', EX + 'add')],
    // An item that comes from elsewhere (a sync, another tab): the store was asked about it first.
    ['an item arrives', () => s.runtime.apply(todo(s.store).addItem('t99', 'Arrived', 3))],
    ['toggle density', () => bus.emit(NS.beh + 'Click', EX + 'density')],
    ['remove the sort key', () => s.runtime.apply({ remove: s.store.match(todos, sortBy, null), add: [] } as Delta)],
    ['toggle density again', () => bus.emit(NS.beh + 'Click', EX + 'density')],
    ['add the sort key back', () => s.runtime.apply({ remove: [], add: [f.quad(todos, sortBy, f.namedNode(EX + 'priority'))] })],
  ]
  return {
    ...s,
    steps,
    html: () => toHTML(s.screen.index, page),
    text: () => toText(text.index, page),
    items: () => s.store.match(todos, f.namedNode(C.item), null).length,
  }
}

describe('a list whose sort key goes and comes back (#682)', () => {
  for (const kind of ['oxigraph', 'n3', 'wat', 'rust'] as const) {
    // N3 has no SPARQL engine: its function rules alone.
    const prefers: Prefer[] = kind === 'n3' ? ['function'] : ['sparql', 'function']
    it(`shows what a from-scratch render shows after every step (${kind}: ${prefers.join(' and ')})`, () => {
      const apps = prefers.map((prefer) => app(kind, prefer))
      for (let i = 0; i < apps[0]!.steps.length; i++) {
        const name = apps[0]!.steps[i]![0]
        for (const a of apps) a.steps[i]![1]()
        const htmls = apps.map((a) => a.html())
        apps.forEach((a, k) => {
          const expected = fromScratch(kind, a.store, prefers[k]!)
          expect(htmls[k], `${name} (${prefers[k]})`).toBe(expected.html)
          expect(a.text(), `${name} (${prefers[k]}, text)`).toBe(expected.text)
          // What it says: every item, the one added too.
          expect(labels(htmls[k]!), `${name} (${prefers[k]}): every item`).toHaveLength(a.items())
        })
        if (htmls.length > 1) expect(htmls[0], `${name}: SPARQL and function renderings differ`).toBe(htmls[1])
      }
      // Sorted by priority: t1..t5 are 0, 9, 8, 7, 6, the arrived one 3, the added one last.
      const sorted = ['Write the core ontology', 'Arrived', 'Draw the provenance overlay', 'Wire up behaviour', 'Benchmark the stores', 'Sketch the style layer', 'Brand new']
      expect(labels(apps[0]!.html())).toEqual(sorted)
      for (const a of apps) a.store.dispose?.()
    }, 120_000)
  }

  it('orders by item IRI while the sort key is gone', () => {
    const a = app('wat', 'sparql')
    for (const [, step] of a.steps.slice(0, 5)) step()
    expect(labels(a.html())).toEqual(['Write the core ontology', 'Sketch the style layer', 'Benchmark the stores', 'Wire up behaviour', 'Draw the provenance overlay', 'Arrived', 'Brand new'])
    a.store.dispose?.()
  })
})

// Host caches without a cap or an owner (docs/RETENTION.md, §3.3): each keeps at most a fixed number
// of entries, or goes with what owns it, however many distinct keys a long session brings.
import { describe, expect, it } from 'vitest'
import { CappedMap } from '../src/capped.ts'
import { createContext } from '../src/engine/context.ts'
import { ruleDeps, ruleDepsCached } from '../src/engine/exact.ts'
import type { Rule } from '../src/engine/rules.ts'
import { MOD } from '../src/ns.ts'
import { createStore } from '../src/node/stores.ts'
import { DomRenderer } from '../src/render/dom.ts'
import type { GraphStore } from '../src/store/types.ts'
import { mountShell } from './harness.ts'

describe('host caches', () => {
  it('a capped map forgets its oldest key past its cap', () => {
    const m = new CappedMap<string, number>(3)
    for (let i = 0; i < 10; i++) m.set('k' + i, i)
    expect([...m.keys()]).toEqual(['k7', 'k8', 'k9'])
    m.set('k8', 80) // an existing key is not a new one
    expect(m.size).toBe(3)
  })

  it("a rule context's NamedNodes by IRI stay capped", () => {
    const store = createStore('oxigraph')
    const ctx = createContext(store, [store.factory.defaultGraph()], MOD.Screen)
    for (let i = 0; i < 20_000; i++) ctx.nn(`urn:test:subject-${i}`)
    expect(ctx.footprint!().names).toBeLessThanOrEqual(8192)
  })

  it('the exact-dependency cache stays capped however many rule texts come', () => {
    const store = createStore('oxigraph')
    const f = store.factory
    for (let i = 0; i < 2100; i++) {
      const rule = { queryParts: [`CONSTRUCT { `, ` <urn:p> ?o } WHERE { `, ` <urn:p${i}> ?o }`] } as unknown as Rule
      ruleDeps(f, rule)
    }
    expect(ruleDepsCached(f)).toBeLessThanOrEqual(2048)
  })

  it("the engine store's term objects for IRIs it never took do not stay", () => {
    const store = createStore('wat') as GraphStore & { footprint(): Record<string, number> }
    const f = store.factory
    store.loadTurtle('<urn:a> <urn:p> "x" .')
    // Looked up, never stored: a subject per URL served, say.
    for (let i = 0; i < 50_000; i++) store.match(f.namedNode(`urn:unknown:${i}`), null, null)
    for (let i = 0; i < 50_000; i++) f.literal(`never stored ${i}`)
    const { freshIris, freshLiterals } = store.footprint()
    expect(freshIris + freshLiterals).toBeLessThanOrEqual(8192)
    // What is stored is still found, by a term made again.
    expect(store.match(f.namedNode('urn:a'), null, null)).toHaveLength(1)
    expect(store.match(null, null, f.literal('x'))).toHaveLength(1)
  })

  it("the engine store's literals are shared by value and kind, and its terms keep one shape (#671)", () => {
    type Compacting = GraphStore & { compact(): unknown }
    const store = createStore('wat') as Compacting
    const f = store.factory
    const int = f.namedNode('http://www.w3.org/2001/XMLSchema#integer')
    const object = (i: number) => (i % 4 === 0 ? f.literal(`v${i}`, 'en') : i % 4 === 1 ? f.literal(`v${i}`, { language: 'ar', direction: 'rtl' } as never) : i % 4 === 2 ? f.literal(String(i), int) : f.literal(`v${i}`))
    for (let i = 0; i < 2000; i++) store.add(f.quad(f.namedNode(`urn:s${i}`), f.namedNode('urn:p'), object(i)))
    const found = (i: number) => store.match(f.namedNode(`urn:s${i}`), null, null)[0]!.object
    for (let i = 0; i < 8; i++) expect(found(i)).toBe(object(i))
    // One value in several kinds is several terms.
    const kinds = [f.literal('v0', 'en'), f.literal('v0', 'de'), f.literal('v0'), f.literal('v0', { language: 'en', direction: 'ltr' } as never), f.literal('v0', int)]
    expect(new Set(kinds).size).toBe(kinds.length)
    // Its id slots are there from the start: holding an id adds no property, and losing one deletes none
    // (a property added or deleted later puts each term object in dictionary mode, some 200 bytes).
    const kept = found(2)
    const keys = Reflect.ownKeys(kept)
    const other = createStore('wat') as Compacting
    other.add(f.quad(f.namedNode('urn:s2'), f.namedNode('urn:p'), kept))
    for (let i = 1000; i < 2000; i++) store.delete(store.match(f.namedNode(`urn:s${i}`), null, null)[0]!)
    for (let k = 0; k < 3; k++) store.compact(), store.match(null, null, null), other.compact()
    expect(found(2)).toBe(kept)
    expect(object(2)).toBe(kept)
    expect(Reflect.ownKeys(kept)).toEqual(keys)
    expect(other.match(null, null, kept)).toHaveLength(1)
    expect(store.match(null, null, f.literal('v1500'))).toHaveLength(0)
    store.add(f.quad(f.namedNode('urn:x'), f.namedNode('urn:p'), f.literal('v1500', 'en')))
    expect(store.match(f.namedNode('urn:x'), null, null)[0]!.object).toBe(f.literal('v1500', 'en'))
  })

  // A term object holds the ids of two engine stores; a third store's takes one store's slot. That
  // store then finds the term by its value again: an IRI it looked up before it held it is not
  // "unknown" for good (#682, a list that lost an item another store's projection had seen).
  for (const kind of ['wat', 'rust'] as const)
    it(`an engine store (${kind}) finds what it holds after other stores take the same term objects (#682)`, () => {
      const [a, b, c] = [createStore(kind), createStore(kind), createStore(kind)]
      const f = a.factory
      const [s, p, o] = [f.namedNode('urn:682:s'), f.namedNode('urn:682:p'), f.namedNode('urn:682:o')]
      expect(a.match(s, p, o)).toHaveLength(0) // looked up before it is there
      a.add(f.quad(s, p, o))
      expect(a.match(s, p, o)).toHaveLength(1)
      b.add(b.factory.quad(s, p, o))
      c.add(c.factory.quad(s, p, o))
      expect(a.match(s, p, o)).toHaveLength(1)
      expect(a.match(s, null, null)).toHaveLength(1)
      expect(a.match(null, null, o)).toHaveLength(1)
      expect(b.match(s, p, o)).toHaveLength(1)
      expect(c.match(s, p, o)).toHaveLength(1)
      for (const x of [a, b, c]) x.dispose?.()
    })

  it('a renderer or islands let go no longer hear of the index', () => {
    const h = mountShell(1)
    const consumers = () => h.screen.index.footprint().consumers!
    const before = consumers()
    const other = new DomRenderer(h.screen.index, h.document.createElement('div'), 'https://semblance.dev/demo#shell')
    expect(consumers()).toBe(before + 1)
    other.dispose()
    expect(consumers()).toBe(before)
  })

  it("a few clipboard documents' text projections are kept, not one per document ever copied", () => {
    const h = mountShell(1)
    const projections = () => h.runtime.footprint().projections!
    const before = projections()
    const textOf = (root: string) => (h.bus as unknown as { textOf(root: string): unknown }).textOf(root)
    for (let i = 0; i < 12; i++) textOf(`urn:test:document-${i}`)
    expect(projections() - before).toBeLessThanOrEqual(4)
    h.runtime.apply({ add: [h.store.factory.quad(h.store.factory.namedNode('urn:test:x'), h.store.factory.namedNode('urn:test:p'), h.store.factory.literal('y'))], remove: [] })
  })

  // N3 numbers every term it is given and never frees a number: the store copies itself once the
  // dictionary has outgrown what is stored, in idle time a slice at a time, writes going to both.
  for (const kind of ['n3', 'hybrid'] as const)
    it(`the ${kind} store's dictionary follows what is stored`, () => {
      const store = createStore(kind)
      const f = store.factory
      const p = f.namedNode('urn:p')
      store.loadTurtle('<urn:a> <urn:p> "kept" .')
      const terms = () => store.footprint!().terms!
      store.maintain!(0) // the first upkeep measures the dictionary
      const start = terms()
      // Events come and go: each brings terms of its own, and the log keeps its latest 10.
      const quad = (i: number) => f.quad(f.namedNode(`urn:event:${i}`), p, f.literal(`value ${i}`))
      for (let i = 0; i < 30_000; i++) {
        store.add(quad(i))
        if (i >= 10) store.delete(quad(i - 10))
        // Idle time, in slices too short to copy everything at once: the copy spans writes.
        if (i % 100 === 0) store.maintain!(0.05)
      }
      while (store.maintain!(5));
      expect(terms()).toBeLessThan(start + 3 * 5_000)
      // What is stored is all there, in both copies.
      expect(store.size!()).toBe(11)
      expect(store.match(null, p, null).map((q) => q.object.value).sort()).toEqual(['kept', ...Array.from({ length: 10 }, (_, k) => `value ${29_990 + k}`)].sort())
      if (kind === 'hybrid') expect(store.select('SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }', [f.defaultGraph()])[0]!.get('n')!.value).toBe('11')
      // compact() copies at once.
      for (let i = 0; i < 20_000; i++) store.add(f.quad(f.namedNode(`urn:more:${i}`), p, f.literal('x')))
      for (let i = 0; i < 20_000; i++) store.delete(f.quad(f.namedNode(`urn:more:${i}`), p, f.literal('x')))
      expect(store.compact!()!.terms).toBeLessThan(start + 100)
      expect(terms()).toBeLessThan(start + 100)
      expect(store.size!()).toBe(11)
    })
})

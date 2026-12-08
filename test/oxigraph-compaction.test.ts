// The Oxigraph store rebuilds itself from its live quads in idle slices (maintain), as the hybrid store
// does, not at whichever delete crosses the line (#610): what it holds, blank nodes included, is the
// same throughout, and writes made while a rebuild is under way are kept.
import type { Quad } from '@rdfjs/types'
import { DataFactory } from 'n3'
import { describe, expect, it } from 'vitest'
import { createStore } from '../src/node/load.ts'
import { quadKey } from '../src/rdf.ts'
import type { GraphStore } from '../src/store/types.ts'

const P = 'urn:p'

function filled(n: number) {
  const store = createStore('oxigraph')
  const f = store.factory
  const quads: Quad[] = []
  for (let i = 0; i < n; i++) {
    // Every third one about a blank node, every fifth in a named graph.
    const s = i % 3 ? f.namedNode(`urn:s${i}`) : DataFactory.blankNode(`b${i}`)
    quads.push(f.quad(s, f.namedNode(P), f.literal(String(i)), i % 5 ? f.defaultGraph() : f.namedNode('urn:g')))
  }
  for (const q of quads) store.add(q)
  return { store, f, quads }
}

const held = (store: GraphStore) => new Set(store.match(null, null, null, null).map(quadKey))

describe('Oxigraph compaction in idle slices (#610)', () => {
  it('a delete past the threshold does not rebuild; idle slices do, and keep every quad and its blank nodes', () => {
    const { store, f, quads } = filled(30_000)
    const gone = quads.filter((_, i) => i % 2 === 0)
    for (const q of gone) store.delete(q)
    const expected = new Set(quads.filter((_, i) => i % 2).map(quadKey))
    expect(held(store)).toEqual(expected)
    // Idle time: slices of no budget each, writes in between.
    const late = f.quad(DataFactory.blankNode('late'), f.namedNode(P), f.literal('late'))
    let slices = 0
    while (store.maintain!(0)) {
      slices++
      if (slices === 2) {
        store.add(late)
        // Deleted while the rebuild runs: one of the dump's later lines, and one added meanwhile.
        store.delete(quads[quads.length - 1]!)
        store.add(f.quad(f.namedNode('urn:brief'), f.namedNode(P), f.literal('brief')))
        store.delete(f.quad(f.namedNode('urn:brief'), f.namedNode(P), f.literal('brief')))
      }
    }
    expect(slices).toBeGreaterThan(10)
    expected.add(quadKey(late))
    expected.delete(quadKey(quads[quads.length - 1]!))
    expect(held(store)).toEqual(expected)
    // A blank node is found by its label, as before.
    expect(store.match(DataFactory.blankNode('b3'), null, null)).toHaveLength(1)
    expect(store.has(late)).toBe(true)
    expect(store.maintain!(0)).toBe(false)
  })

  it('without idle time, it still rebuilds once deletions pile up', () => {
    const { store, quads } = filled(60_000)
    for (const q of quads.slice(0, 50_000)) store.delete(q)
    expect(held(store)).toEqual(new Set(quads.slice(50_000).map(quadKey)))
  })

  it('a load while a rebuild is under way drops it, and nothing is lost', () => {
    const { store, quads } = filled(20_000)
    for (const q of quads.slice(0, 12_000)) store.delete(q)
    expect(store.maintain!(0)).toBe(true)
    store.loadTurtle('<urn:t> <urn:p> _:x . _:x <urn:p> "deep" .')
    while (store.maintain!(0));
    const all = held(store)
    expect(all.size).toBe(8_000 + 2)
    expect(store.match(null, null, store.factory.literal('deep'))).toHaveLength(1)
  })
})
